import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  type MutationCtx,
} from "./_generated/server";
import { resolveAgentForUser } from "./agents";
import {
  appendUserTurn,
  displayNameFromIdentity,
  isThreadRunning,
} from "./turns";

/* The approval gate's ledger (see agentKit/policy.ts). When an agent that
   may take actions reaches for an integration call that changes something,
   the stream records the exact call here as pending and puts an approval
   card on the reply. The call only ever runs once the user approves it in
   their own signed-in session: decideApproval checks ownership, and the
   stream consumes one approved, unused, unexpired row per run. The model
   has no path to write an approval, so it cannot approve itself. */

/** How long an approval stays usable after the user grants it. */
export const APPROVAL_TTL_MS = 30 * 60 * 1000;
const MAX_ARGUMENTS_CHARS = 8_000;
const SCAN_LIMIT = 50;

const actionArgs = {
  userId: v.string(),
  threadId: v.id("threads"),
  integration: v.string(),
  tool: v.string(),
  arguments: v.string(),
};

/** Record a pending action and swap the call's pending tool chip on the reply
 *  for an approval card. */
export const requestApproval = internalMutation({
  args: {
    ...actionArgs,
    assistantId: v.id("messages"),
    agentKey: v.string(),
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<Id<"agentApprovals">> => {
    const assistant = await ctx.db.get(args.assistantId);
    if (
      !assistant ||
      assistant.userId !== args.userId ||
      assistant.threadId !== args.threadId
    ) {
      throw new Error("Assistant message not found");
    }
    const agent = await resolveAgentForUser(ctx, args.userId, args.agentKey);
    if (!agent) throw new Error("Agent not found");

    const argumentsText = args.arguments.slice(0, MAX_ARGUMENTS_CHARS);
    const approvalId = await ctx.db.insert("agentApprovals", {
      userId: args.userId,
      threadId: args.threadId,
      assistantId: args.assistantId,
      agentKey: agent.key,
      agentName: agent.name,
      integration: args.integration,
      tool: args.tool,
      arguments: argumentsText,
      status: "pending",
      createdAt: Date.now(),
    });

    const phases = [...(assistant.phases ?? [])];
    let pendingChip = -1;
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "mcp" && phase.pending) {
        pendingChip = i;
        break;
      }
    }
    const offset =
      pendingChip >= 0 ? phases[pendingChip].contentOffset : args.contentOffset;
    const card = {
      kind: "approval" as const,
      approvalId,
      agentName: agent.name,
      server: args.integration,
      tool: args.tool,
      arguments: argumentsText,
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    };
    if (pendingChip >= 0) phases[pendingChip] = card;
    else phases.push(card);
    await ctx.db.patch(args.assistantId, { phases, updatedAt: Date.now() });
    return approvalId;
  },
});

function sameAction(
  row: Doc<"agentApprovals">,
  action: { integration: string; tool: string; arguments: string },
) {
  return (
    row.integration.trim().toLowerCase() ===
      action.integration.trim().toLowerCase() &&
    row.tool === action.tool &&
    row.arguments === action.arguments.slice(0, MAX_ARGUMENTS_CHARS)
  );
}

/**
 * Use up the user's approval for this exact call, if they gave one. True
 * means the call may run now; the row is marked used in the same
 * transaction, so one approval runs one call.
 */
export const consumeApproval = internalMutation({
  args: { ...actionArgs, now: v.optional(v.number()) },
  handler: async (ctx, args): Promise<boolean> => {
    const now = args.now ?? Date.now();
    const approved = await ctx.db
      .query("agentApprovals")
      .withIndex("by_thread_and_status", (q) =>
        q.eq("threadId", args.threadId).eq("status", "approved"),
      )
      .take(SCAN_LIMIT);
    const match = approved.find(
      (row) =>
        row.userId === args.userId &&
        sameAction(row, args) &&
        row.decidedAt !== undefined &&
        now - row.decidedAt <= APPROVAL_TTL_MS,
    );
    if (!match) return false;
    await ctx.db.patch(match._id, { status: "used", usedAt: now });
    return true;
  },
});

async function markCard(
  ctx: MutationCtx,
  row: Doc<"agentApprovals">,
  decision: "approved" | "denied",
) {
  const message = await ctx.db.get(row.assistantId);
  if (!message) return;
  const phases = (message.phases ?? []).map((phase) =>
    phase.kind === "approval" && phase.approvalId === row._id
      ? { ...phase, decision }
      : phase,
  );
  await ctx.db.patch(row.assistantId, { phases, updatedAt: Date.now() });
}

/** The user's answer to an approval card. Approving also continues the chat
 *  so the agent can run the call; denying just closes the card. */
export const decideApproval = mutation({
  args: {
    approvalId: v.id("agentApprovals"),
    decision: v.union(v.literal("approved"), v.literal("denied")),
  },
  handler: async (ctx, { approvalId, decision }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Sign in to answer this.");
    const row = await ctx.db.get(approvalId);
    if (!row || row.userId !== identity.subject) {
      throw new ConvexError("That approval request doesn't exist.");
    }
    if (row.status !== "pending") {
      throw new ConvexError("You already answered this one.");
    }
    await ctx.db.patch(approvalId, { status: decision, decidedAt: Date.now() });
    await markCard(ctx, row, decision);
    if (decision === "approved") {
      const userName = await displayNameFromIdentity(ctx);
      await ctx.scheduler.runAfter(
        0,
        internal.agentApprovals.continueAfterApproval,
        { approvalId, ...(userName ? { userName } : {}) },
      );
    }
    return null;
  },
});

/** Start the turn that runs an approved call: a short user line saying so,
 *  then a normal reply. Skipped while another reply is still running; the
 *  approval stays usable and the user can say "go ahead" themselves. */
export const continueAfterApproval = internalMutation({
  args: { approvalId: v.id("agentApprovals"), userName: v.optional(v.string()) },
  handler: async (ctx, { approvalId, userName }) => {
    const row = await ctx.db.get(approvalId);
    if (!row || row.status !== "approved") return null;
    const thread = await ctx.db.get(row.threadId);
    if (!thread || thread.userId !== row.userId || thread.lock) return null;
    if (await isThreadRunning(ctx, row.threadId)) return null;
    const now = Date.now();
    const model = thread.model ?? "Auto";
    await ctx.db.patch(row.threadId, { updatedAt: now });
    await appendUserTurn(ctx, {
      threadId: row.threadId,
      userId: row.userId,
      content: `Approved. Go ahead and run "${row.tool}" on ${row.integration}.`,
      attachments: undefined,
      mentions: undefined,
      skillMentions: undefined,
      options: { thinking: false, search: false, model },
      model,
      userName,
      now,
    });
    return null;
  },
});
