import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { cardOf, patchCard } from "./agentKit/approvalCardState";
import { approvedReadFields, approvedReadSnapshot } from "./agentKit/approvedReadLedger";
import { asSent } from "./aiPlans/moved";
import { mcpServerRevision, sha256Hex } from "./agentKit/binding";
import {
  partialSettingsChanged,
  partialSnapshotFor,
  samePartialApproval,
  selectPartialApproval,
  type PartialSnapshot,
} from "./agentKit/partialApprovalLedger";
import { UNCONFIRMED_CHANGES } from "./agentKit/partialApprovalOutcome";
import {
  canonicalArguments,
  filterServersForAgent,
  type ConsumedApproval,
  MAX_GATED_ARGUMENTS_CHARS,
  type NoCard,
  PLAIN_CHAT_APPROVAL_KEY,
  PLAIN_CHAT_APPROVER_NAME,
} from "./agentKit/policy";
import { approvedLine, cleanWords, describeGatedCall } from "./agentKit/plainWords";
import { appSaysValidator, wordingValidator } from "./agentKit/validators";
import type { ResolvedAgent } from "./agentKit/spec";
import { aiOffSentence, appsWithAiOff } from "./connectedApps/aiOff";
import { isComposioReady } from "./connectors/state";
import { signInAgain } from "./inference/callOutcome";
import { isUnreached, readMcpFailure } from "./inference/mcpDiagnostics";
import { assertOpenAttempt, attemptStreamId, isOpenAttempt } from "./inference/replyAttempt";
import type { MessagePhase } from "./validators";
import { requireAgentBinding, resolveAgentBinding, resolveAgentForUser } from "./agents";
import { drainQueuedMessages } from "./messageQueue";
import {
  appendUserTurn,
  displayNameFromIdentity,
  isThreadRunning,
  LIVE_ASSISTANT_STATUSES,
} from "./turns";
import { assertStillAllowed, isStillAllowed, mutation } from "./membership/guard";
import { isTurnedOff, refuseWhenTurnedOff, turnedOffText } from "./workspaceModules";

export { ranActions } from "./agentKit/approvalCardState";

/* The approval gate's ledger (see agentKit/policy.ts). When an agent that
   may take actions reaches for an integration call its server does not mark
   read-only, the stream records the exact call here as pending and puts an
   approval card on the reply. The call only ever runs once the user approves
   it in their own signed-in session: decideApproval checks ownership, and
   the stream consumes one approved, unused, unexpired row per run. The model
   has no path to write an approval, so it cannot approve itself.

   An approval is bound to the full canonical arguments (by SHA-256), the
   resolved server row and its config revision, the thread, and the agent
   and its recipe revision. If any of those change, the approval is void:
   consuming it fails, and its continuation turn never starts.

   A chat with no agent uses the same ledger under PLAIN_CHAT_APPROVAL_KEY
   (agentKit/policy.ts): its rows bind to the thread staying agent-free
   instead of to an agent recipe, and everything else (arguments, server
   row and revision, thread, seat, expiry, one use) is the same. "Agent-free"
   means the thread's agent doesn't resolve (threadRunsAsAgent), so a chat
   whose agent was deleted counts as plain, exactly as inference does.

   An approval is used only by the continuation turn it started: the stream
   passes that turn's approvalContinuation id to consumeApproval, and no
   other turn can use it. If that turn's reply ends without making the
   call, the approval closes: its card says nothing was sent and why, and a
   redone reply asks again. Switching the chat's agent (either way) voids
   every open approval in it.

   One approval runs an action once, so an action never waits on two cards.
   A reply that asks for exactly the same call again gets no new card while
   the first one can still run it (onLiveCard), and closes it when it can't.
   A reply started by an approval never offers an action that already ran.
   When a person asks for it again, its card warns that it may run twice
   (`repeat`), and a card without that warning doesn't run it. */

/** Whether this thread currently runs as an agent the owner may use. A
 *  deleted or unknown agent reads as plain, matching getRequestForStream. */
async function threadRunsAsAgent(
  ctx: QueryCtx | MutationCtx,
  thread: Pick<Doc<"threads">, "userId" | "agentId">,
): Promise<boolean> {
  return (await resolveAgentForUser(ctx, thread.userId, thread.agentId)) !== null;
}

/** How long an approval stays usable after the user grants it. */
export const APPROVAL_TTL_MS = 30 * 60 * 1000;
/** How long an unanswered card can still be answered. */
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
/** Rows older than this are no longer actionable and get pruned. */
export const APPROVAL_RETENTION_MS = PENDING_TTL_MS + APPROVAL_TTL_MS;
const MATCH_LIMIT = 10;
const PRUNE_BATCH = 200;

const ASK_AGAIN = "Ask again if you still want it.";
const AGENT_SWITCHED = `This chat's agent was changed. ${ASK_AGAIN}`;
const REPLY_STOPPED = `The reply was stopped or started over before it ran. ${ASK_AGAIN}`;
const REPLY_ENDED = `The reply ended before it ran. ${ASK_AGAIN}`;
const ON_ANOTHER_CARD = "You already approved this on another card.";
const ON_NEWER_CARD = "A newer card took its place.";
const SCHEMA_CHANGED = "The app changed which fields it accepts. Ask again to review the new request.";
const appPaused = (integration: string) =>
  `${integration} is paused. Resume it on the Integrations page, then ask again.`;
/** Whether the person is signed in to this app. If not, no reply gets it. */
function isSignedIn(server: Doc<"mcpServers">) {
  return server.authMode === "oauth" ? server.oauth?.connected === true : isComposioReady(server);
}

/** Whose account a call to this app runs on, as its card shows it: who signed
 *  in, or the address of a server the person added themselves. Undefined when
 *  we don't know. */
function accountOf(server: Doc<"mcpServers">): string | undefined {
  if (server.composio) {
    const name = "status" in server.composio ? server.composio.accountName : null;
    return cleanWords(name ?? "", 120) || undefined;
  }
  if (server.integrationId || !URL.canParse(server.url)) return undefined;
  return new URL(server.url).host;
}

/** Why an approval no longer applies and what to do about it, for its card,
 *  or null when it still does. Checks the live thread, agent and server
 *  against what the row was bound to. */
export async function approvalBindingProblem(
  ctx: QueryCtx | MutationCtx,
  row: Pick<
    Doc<"agentApprovals">,
    | "userId"
    | "threadId"
    | "agentKey"
    | "agentRevision"
    | "integration"
    | "serverId"
    | "serverRevision"
    | "partialApproval"
    | "tool"
  >,
): Promise<string | null> {
  const thread = await ctx.db.get(row.threadId);
  if (!thread || thread.userId !== row.userId) return "This chat is gone.";
  if (thread.lock) return "This chat is locked.";
  if (thread.incognito) {
    return "Actions that need approval are off in incognito chats.";
  }
  let agent: ResolvedAgent | null = null;
  if (row.agentKey === PLAIN_CHAT_APPROVAL_KEY) {
    if (await threadRunsAsAgent(ctx, thread)) return AGENT_SWITCHED;
  } else {
    if (thread.agentId !== row.agentKey) return AGENT_SWITCHED;
    const binding = await resolveAgentBinding(ctx, row.userId, row.agentKey);
    if (!binding || binding.revision !== row.agentRevision) {
      return `This agent has changed or isn't available any more. ${ASK_AGAIN}`;
    }
    if (binding.agent.permissions.mode !== "ask_before_actions") {
      return "This agent is read-only now. Pick one that can take actions, then ask again.";
    }
    agent = binding.agent;
  }
  if (await isTurnedOff(ctx, row.userId, "integrations")) return turnedOffText("integrations");
  if (!row.serverId || !row.serverRevision) {
    return `This request can't be matched to an app. ${ASK_AGAIN}`;
  }
  const server = await ctx.db.get(row.serverId);
  if (!server || server.userId !== row.userId) {
    return `${row.integration} was removed. Add it again on the Integrations page, then ask again.`;
  }
  if (!server.enabled) return appPaused(row.integration);
  // A reply only gets apps that are signed in and that its agent names
  // (getRequestForStream), so without either the call couldn't be made.
  if (!isSignedIn(server)) return signInAgain(row.integration);
  if ((await mcpServerRevision(server)) !== row.serverRevision) {
    return `${row.integration} was reconnected or its settings changed. ${ASK_AGAIN}`;
  }
  if (row.partialApproval && partialSettingsChanged(server.url, row.tool, row.partialApproval)) {
    return `This app's field approval settings changed. ${ASK_AGAIN}`;
  }
  if (filterServersForAgent([server], agent).length === 0) {
    return `${row.integration} is now called "${server.name}", so this agent can't find it. Add it to the agent, then ask again.`;
  }
  return null;
}

/** This chat's approvals with one status. */
async function approvalsWith(
  ctx: QueryCtx | MutationCtx,
  threadId: Id<"threads">,
  status: Doc<"agentApprovals">["status"],
) {
  return await ctx.db
    .query("agentApprovals")
    .withIndex("by_thread_and_status", (q) => q.eq("threadId", threadId).eq("status", status))
    .collect();
}

type Call = Pick<Doc<"agentApprovals">, "serverId" | "tool" | "arguments">;

/** The same action, even if its app was reconnected or renamed in between. */
function sameAction(a: Call, b: Call) {
  return a.serverId === b.serverId && a.tool === b.tool && a.arguments === b.arguments;
}

async function revoke(
  ctx: MutationCtx,
  row: Doc<"agentApprovals">,
  outcome: "cancelled" | "expired",
  reason?: string,
) {
  await ctx.db.patch(row._id, { status: "revoked", continuation: undefined });
  await patchCard(ctx, row, { outcome, ...(reason ? { reason } : {}) });
}

/** Why this approval, or a card still waiting for one, can't lead to a run any
 *  more, or null when it can. `used` is the chat's used approvals: a long day
 *  has many, so they are read once for all its cards. */
async function deadReason(
  ctx: QueryCtx | MutationCtx,
  row: Doc<"agentApprovals">,
  used: Doc<"agentApprovals">[],
) {
  const age = Date.now() - (row.decidedAt ?? row.createdAt);
  if (age > (row.status === "approved" ? APPROVAL_TTL_MS : PENDING_TTL_MS)) {
    return `It expired. ${ASK_AGAIN}`;
  }
  // A redone reply loses its cards, and they can't be answered any more.
  const card = cardOf(await ctx.db.get(row.assistantId), row._id);
  if (!card) return REPLY_STOPPED;
  // A card that warned about that (`repeat`) was asked for after another one
  // ran the action, so it may run it again.
  const projected = row.partialApproval?.selection?.arguments;
  if (!card.repeat && (
    hasRun(used, row) || (projected && hasRun(used, { ...row, arguments: projected }))
  )) {
    return ON_ANOTHER_CARD;
  }
  return await approvalBindingProblem(ctx, row);
}

/** Whether one of these used approvals ran this action, or may have. */
function hasRun(used: Doc<"agentApprovals">[], call: Call) {
  return used.some((row) => row.outcome !== "failed" &&
    (sameAction(row, call) || (
      row.serverId === call.serverId && row.tool === call.tool &&
      row.partialApproval?.selection?.arguments === call.arguments
    )));
}

/** This chat's cards for an action that are open, or approved and not used. */
async function openCardsFor(ctx: MutationCtx, threadId: Id<"threads">, call: Call) {
  const rows = [
    ...(await approvalsWith(ctx, threadId, "approved")),
    ...(await approvalsWith(ctx, threadId, "pending")),
  ];
  return rows.filter((row) => sameAction(row, call));
}

/** Close this chat's other cards for an action: `keep`, or a card about to go
 *  up, takes over. Even one that can't run any more could come back, like when
 *  a renamed app gets its old name again, and then two could run it. */
async function closeOtherCards(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  call: Call,
  reason: string,
  keep?: Id<"agentApprovals">,
) {
  for (const row of await openCardsFor(ctx, threadId, call)) {
    if (row._id !== keep) await revoke(ctx, row, "cancelled", reason);
  }
}

/** Why this call needs no new card, when it's already on one that can run it. */
async function onLiveCard(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  call: Call & Pick<Doc<"agentApprovals">, "currentValues" | "partialApproval">,
  used: Doc<"agentApprovals">[],
): Promise<NoCard | null> {
  for (const row of await openCardsFor(ctx, threadId, call)) {
    if (row.currentValues !== call.currentValues) continue;
    if (!samePartialApproval(row.partialApproval, call.partialApproval)) continue;
    if (await deadReason(ctx, row, used)) continue;
    return row.status === "approved" ? "approved" : "waiting";
  }
  return null;
}

/** Record a pending action and swap the call's pending tool chip on the reply
 *  for an approval card. Returns the new approval, or why no card went up. */
export const requestApproval = internalMutation({
  args: {
    userId: v.string(),
    threadId: v.id("threads"),
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    agentKey: v.string(),
    serverId: v.id("mcpServers"),
    serverRevision: v.string(),
    integration: v.string(),
    tool: v.string(),
    arguments: v.string(),
    currentValues: v.optional(v.string()),
    inputSchema: v.optional(v.string()),
    contentOffset: v.optional(v.number()),
    idempotencyKey: v.optional(v.string()),
    // Plain-word lines for the card (agentKit/plainWords.ts describeGatedCall).
    actions: v.optional(v.array(v.string())),
    wording: v.optional(v.array(wordingValidator)),
    appSays: v.optional(appSaysValidator),
    /** The approval the asking reply was started to run, if any. */
    approvalContinuation: v.optional(v.id("agentApprovals")),
    /** The app says this tool only reads. Any app can say so: it only decides
     *  whether an approved reply may ask for the same action again. */
    onlyReads: v.optional(v.boolean()),
    /** The chat's earlier cards say this action already ran (ranActions). */
    ranBefore: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<Id<"agentApprovals"> | { noCard: NoCard }> => {
    // Same transaction as the row it writes: a removed member gets no card.
    await assertStillAllowed(ctx, args.userId);
    // Cancelled while this reply was running: it was stopped, or its request
    // was redone. The reply that takes over asks. A card from this one too
    // could run the action twice.
    const own = args.approvalContinuation ? await ctx.db.get(args.approvalContinuation) : null;
    if (own?.status === "revoked") return { noCard: "cancelled" };
    const canonical = canonicalArguments(args.arguments);
    if (canonical === null) throw new ConvexError("Those arguments aren't valid JSON.");
    if (canonical.length > MAX_GATED_ARGUMENTS_CHARS) {
      throw new ConvexError(
        `This action's arguments are too long to approve (over ${MAX_GATED_ARGUMENTS_CHARS.toLocaleString("en-US")} characters).`,
      );
    }
    const connectedServer = await ctx.db.get(args.serverId);
    const server = connectedServer?.userId === args.userId ? connectedServer : null;
    const thread = await ctx.db.get(args.threadId);
    if (!thread || thread.userId !== args.userId) throw new Error("Thread not found");
    const partialApproval = server
      ? partialSnapshotFor(server.url, args.tool, canonical, args.inputSchema)
      : undefined;
    const call = {
      serverId: args.serverId,
      tool: args.tool,
      arguments: canonical,
      currentValues: server ? await approvedReadSnapshot(ctx, thread, server, { ...args, arguments: canonical }, Date.now()) : undefined,
      ...(partialApproval ? { partialApproval } : {}),
    };
    // A retried call returns the card it already raised. Some models number
    // their calls the same way in every reply, so a redone reply can repeat a
    // key whose card went with the old one: that call needs a card of its own.
    if (args.idempotencyKey) {
      const existing = await ctx.db
        .query("agentApprovals")
        .withIndex("by_idempotency_key", (q) =>
          q.eq("idempotencyKey", args.idempotencyKey),
        )
        .order("desc")
        .first();
      if (
        existing &&
        existing.userId === args.userId &&
        existing.threadId === args.threadId &&
        existing.assistantId === args.assistantId &&
        existing.agentKey === args.agentKey &&
        existing.serverRevision === args.serverRevision &&
        existing.currentValues === call.currentValues &&
        samePartialApproval(existing.partialApproval, partialApproval) &&
        sameAction(existing, call) &&
        cardOf(await ctx.db.get(existing.assistantId), existing._id)
      ) {
        return existing._id;
      }
    }
    const assistant = await ctx.db.get(args.assistantId);
    if (
      !assistant ||
      assistant.userId !== args.userId ||
      assistant.threadId !== args.threadId
    ) {
      throw new Error("Assistant message not found");
    }
    assertOpenAttempt(assistant, args.streamId);
    if (thread.incognito) {
      throw new ConvexError("Actions that need approval are off in incognito chats.");
    }
    if (thread.lock) throw new ConvexError("This chat is locked.");
    let approver: { key: string; name: string; revision?: string };
    if (args.agentKey === PLAIN_CHAT_APPROVAL_KEY) {
      if (await threadRunsAsAgent(ctx, thread)) {
        throw new ConvexError("This chat's agent changed.");
      }
      approver = { key: PLAIN_CHAT_APPROVAL_KEY, name: PLAIN_CHAT_APPROVER_NAME };
    } else {
      if (thread.agentId !== args.agentKey) {
        throw new ConvexError("This chat's agent changed.");
      }
      const binding = await requireAgentBinding(ctx, args.userId, args.agentKey);
      if (binding.agent.permissions.mode !== "ask_before_actions") {
        throw new ConvexError("This agent is read-only.");
      }
      approver = {
        key: binding.agent.key,
        name: binding.agent.name,
        revision: binding.revision,
      };
    }
    await refuseWhenTurnedOff(ctx, args.userId, "integrations");
    if (!server) {
      throw new ConvexError(`${args.integration} was not found`);
    }
    if (!server.enabled) throw new ConvexError(appPaused(args.integration));
    const serverRevision = await mcpServerRevision(server);
    if (serverRevision !== args.serverRevision) {
      throw new ConvexError("This integration's settings changed. Try again.");
    }
    const used = await approvalsWith(ctx, args.threadId, "used");
    const repeat = args.ranBefore === true || hasRun(used, call);
    // Nobody asked for anything else in a reply an approval started, so it
    // can't offer to run an action a second time. Reading again is harmless.
    const spent =
      own !== null &&
      ((own.status === "used" && sameAction(own, call)) || (repeat && !args.onlyReads));
    const noCard = spent ? "used" : await onLiveCard(ctx, args.threadId, call, used);
    if (!noCard) await closeOtherCards(ctx, args.threadId, call, ON_NEWER_CARD);
    // Read after closeOtherCards, which may have changed a card on this reply.
    const phases = [...((await ctx.db.get(args.assistantId))?.phases ?? [])];
    // The calls of one reply ask in the order it made them.
    const pendingChip = phases.findIndex((phase) => phase.kind === "mcp" && phase.pending);
    if (noCard) {
      if (pendingChip >= 0) phases.splice(pendingChip, 1);
      await ctx.db.patch(args.assistantId, { phases, updatedAt: Date.now() });
      return { noCard };
    }

    const approvalId = await ctx.db.insert("agentApprovals", {
      userId: args.userId,
      threadId: args.threadId,
      assistantId: args.assistantId,
      agentKey: approver.key,
      ...(approver.revision ? { agentRevision: approver.revision } : {}),
      agentName: approver.name,
      integration: args.integration,
      ...call,
      serverRevision,
      argsHash: await sha256Hex(canonical),
      status: "pending",
      ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}),
      createdAt: Date.now(),
    });

    const account = accountOf(server);
    const offset =
      pendingChip >= 0 ? phases[pendingChip].contentOffset : args.contentOffset;
    const card = {
      kind: "approval" as const,
      approvalId,
      agentName: approver.name,
      server: args.integration,
      tool: args.tool,
      // The full arguments: exactly what runs if the user approves.
      arguments: canonical,
      ...(call.currentValues ? { currentValues: call.currentValues } : {}),
      ...(partialApproval ? { partialApproval: { changes: partialApproval.changes, fields: partialApproval.fields } } : {}),
      ...(args.actions && args.actions.length > 0
        ? { actions: args.actions.slice(0, 50).map((line) => (line.length > 300 ? `${line.slice(0, 299)}…` : line)) }
        : {}),
      ...(args.wording ? { wording: args.wording.slice(0, 50) } : {}),
      ...(args.appSays ? { appSays: args.appSays } : {}),
      ...(account ? { account } : {}),
      ...(repeat ? { repeat } : {}),
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    };
    if (pendingChip >= 0) phases[pendingChip] = card;
    else phases.push(card);
    await ctx.db.patch(args.assistantId, { phases, updatedAt: Date.now() });
    return approvalId;
  },
});

/**
 * Use up the user's approval for this exact call, if they gave one, it is
 * the approval this continuation turn was started for (`approvalId`, from
 * the turn's approvalContinuation), and it is still bound to this thread,
 * agent and server as configured. Returns the approval's id when the call
 * may run now; the row is marked used in the same transaction, so one
 * approval runs one call, in one turn.
 */
export const consumeApproval = internalMutation({
  args: {
    userId: v.string(),
    threadId: v.id("threads"),
    approvalId: v.id("agentApprovals"),
    agentKey: v.string(),
    serverId: v.id("mcpServers"),
    serverRevision: v.string(),
    tool: v.string(),
    arguments: v.string(),
    currentValues: v.optional(v.string()),
    inputSchema: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<ConsumedApproval> => {
    // The approval may be used up to APPROVAL_TTL_MS after it was given.
    // Someone who lost their seat since then gets nothing run, and the
    // answer is distinct from "no approval" so no new card goes up.
    if (!(await isStillAllowed(ctx, args.userId))) return { accessDenied: true as const };
    const now = args.now ?? Date.now();
    const canonical = canonicalArguments(args.arguments);
    if (canonical === null || canonical.length > MAX_GATED_ARGUMENTS_CHARS) {
      return null;
    }
    const row = await ctx.db.get(args.approvalId);
    if (
      !row ||
      row.status !== "approved" ||
      row.decidedAt === undefined ||
      row.decidedAt < now - APPROVAL_TTL_MS ||
      row.threadId !== args.threadId ||
      row.userId !== args.userId ||
      row.agentKey !== args.agentKey ||
      row.serverId !== args.serverId ||
      row.serverRevision !== args.serverRevision ||
      row.tool !== args.tool ||
      row.arguments !== canonical ||
      row.argsHash !== (await sha256Hex(canonical))
    ) {
      return null;
    }
    const problem = await deadReason(ctx, row, await approvalsWith(ctx, row.threadId, "used"));
    if (problem) {
      await revoke(ctx, row, "cancelled", problem);
      return null;
    }
    if (row.currentValues !== await currentSnapshotFor(ctx, row, now)) return null;
    const partial = row.partialApproval;
    if (partial && (!partial.selection || !partial.inputSchema || partial.inputSchema !== args.inputSchema)) {
      await revoke(ctx, row, "cancelled", SCHEMA_CHANGED);
      return { refused: SCHEMA_CHANGED };
    }
    await ctx.db.patch(row._id, {
      status: "used",
      usedAt: now,
      continuation: undefined,
    });
    return partial?.selection ? {
      approvalId: row._id,
      projection: {
        changes: partial.changes,
        ...(partial.metaKey ? { metaKey: partial.metaKey } : {}),
        arguments: partial.selection.arguments,
        fields: partial.fields,
        approved: partial.selection.fields,
      },
    } : row._id;
  },
});

/** Right before an approved call is sent: why its approval no longer fits
 *  the chat (agent switched, chat locked or gone, card gone, integration
 *  changed), or null when it still does. The row is already used by then, so
 *  this reads the live binding directly instead of looking for an open
 *  approval. */
export const approvalStillBound = internalMutation({
  args: { approvalId: v.id("agentApprovals"), userId: v.string() },
  handler: async (
    ctx,
    { approvalId, userId },
  ): Promise<string | null | { accessDenied: true }> => {
    // One read for both: the seat, and the approval as consumed.
    if (!(await isStillAllowed(ctx, userId))) return { accessDenied: true as const };
    const row = await ctx.db.get(approvalId);
    if (!row || row.userId !== userId) return "This request is gone.";
    // Consumed by this call and not settled or voided since. An agent
    // switch in between (even one switched back) set bindingVoidedAt.
    if (row.status !== "used" || row.outcome !== undefined || row.bindingVoidedAt) {
      return "The chat's agent changed after you approved it.";
    }
    // The reply it was approved for: stopped, or started over on a new stream.
    const streamId = row.continuationStreamId;
    const reply = streamId
      ? await ctx.db
          .query("messages")
          .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
          .first()
      : null;
    if (!streamId || !reply || !isOpenAttempt(reply, streamId)) return "The reply was stopped.";
    // Its card is gone: the reply that asked was retried, or its message edited.
    if (!cardOf(await ctx.db.get(row.assistantId), row._id)) {
      return "The reply that asked for it was started over.";
    }
    const problem = await approvalBindingProblem(ctx, row);
    if (problem) return problem;
    return row.currentValues === await currentSnapshotFor(ctx, row, Date.now())
      ? null
      : "The record values last read in this chat changed. Ask again to review the updated request.";
  },
});

async function currentSnapshotFor(ctx: MutationCtx, row: Doc<"agentApprovals">, now: number) {
  if (!row.serverId) return;
  const [thread, server] = await Promise.all([ctx.db.get(row.threadId), ctx.db.get(row.serverId)]);
  return thread && server ? approvedReadSnapshot(ctx, thread, server, row, now) : undefined;
}

/** A reply is being redone (retry, or an edit of the message before it), or
 *  Stop ended it. An approval its continuation turn hasn't used yet is voided,
 *  so the new reply can't spend it; it asks again instead. Match by the
 *  approval the edited user message continues, by the stream being replaced,
 *  or by the stopped reply that asked for it. */
export async function voidUnusedContinuation(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  which: { approvalId?: Id<"agentApprovals">; streamId?: string; assistantId?: Id<"messages"> },
) {
  if (!which.approvalId && !which.streamId && !which.assistantId) return;
  const rows = await ctx.db
    .query("agentApprovals")
    .withIndex("by_thread_and_status", (q) =>
      q.eq("threadId", threadId).eq("status", "approved"),
    )
    .collect();
  for (const row of rows) {
    if (
      (which.approvalId !== undefined && row._id === which.approvalId) ||
      (which.streamId !== undefined && row.continuationStreamId === which.streamId) ||
      (which.assistantId !== undefined && row.assistantId === which.assistantId)
    ) {
      await revoke(ctx, row, "cancelled", REPLY_STOPPED);
    }
  }
}

/** Void every approval in a thread that could still run: unanswered cards,
 *  approved-but-unused ones (including a queued continuation), and ones
 *  consumed by a call that hasn't been sent or settled yet. Called
 *  when the chat's agent changes, so nothing approved for one context runs
 *  in another. */
export async function voidOpenApprovalsForThread(
  ctx: MutationCtx,
  threadId: Id<"threads">,
) {
  for (const status of ["pending", "approved"] as const) {
    const rows = await ctx.db
      .query("agentApprovals")
      .withIndex("by_thread_and_status", (q) =>
        q.eq("threadId", threadId).eq("status", status),
      )
      .collect();
    for (const row of rows) await revoke(ctx, row, "cancelled", AGENT_SWITCHED);
  }
  // Consumed but not settled: the call may be on its way out. Its last
  // check before sending (approvalStillBound) refuses a row marked here.
  // The card is left alone: whatever happens next settles it truthfully.
  const now = Date.now();
  const inFlight = await ctx.db
    .query("agentApprovals")
    .withIndex("by_thread_and_status", (q) =>
      q.eq("threadId", threadId).eq("status", "used"),
    )
    .collect();
  for (const row of inFlight) {
    if (row.outcome === undefined && !row.bindingVoidedAt) {
      await ctx.db.patch(row._id, { bindingVoidedAt: now });
    }
  }
}

/** How an approved call went, for its card and later turns' history.
 *  `delivery`: "not_sent" means the approval was consumed but no tools/call
 *  request left, so the card reads cancelled; "unknown" means the request left
 *  and nothing shows whether the app did it, so the card says so and the row
 *  stays used (never retried on its own). `answeredError`: the app itself
 *  answered with an error, and the card says that. `reason` is why it didn't work, for
 *  the card. */
export const recordApprovalOutcome = internalMutation({
  args: {
    approvalId: v.id("agentApprovals"),
    ok: v.boolean(),
    delivery: v.optional(v.union(v.literal("not_sent"), v.literal("unknown"))),
    answeredError: v.optional(v.boolean()),
    reason: v.optional(v.string()),
    confirmedFields: v.optional(v.array(v.string())),
    approvedRead: v.optional(v.object({ key: v.string(), values: v.string() })),
  },
  handler: async (ctx, { approvalId, ok, delivery, answeredError, reason, confirmedFields, approvedRead }) => {
    const row = await ctx.db.get(approvalId);
    // The first answer stays. A second one comes from the reply failing
    // afterwards, and says nothing about the action.
    if (!row || row.outcome) return null;
    if (delivery === "not_sent") {
      const problem = row.bindingVoidedAt ? AGENT_SWITCHED : await approvalBindingProblem(ctx, row);
      await revoke(ctx, row, "cancelled", problem ?? (row.partialApproval ? reason : undefined) ?? REPLY_STOPPED);
      return null;
    }
    const partial = row.partialApproval;
    const approved = partial?.selection?.fields;
    const confirmed = approved?.filter((field) => confirmedFields?.includes(field));
    const unconfirmed = ok && approved && confirmed?.length !== approved.length;
    const outcome = delivery === "unknown" || unconfirmed ? "unknown" : ok ? "executed" : "failed";
    const settledReason = reason ?? (unconfirmed ? UNCONFIRMED_CHANGES : undefined);
    const readFields = approvedRead && outcome === "executed" && await isStillAllowed(ctx, row.userId) &&
      !await approvalBindingProblem(ctx, row)
      ? await approvedReadFields(ctx, row, approvedRead, Date.now())
      : {};
    await ctx.db.patch(approvalId, { outcome, ...readFields });
    await patchCard(ctx, row, {
      outcome,
      ...(answeredError ? { answeredError } : {}),
      ...(settledReason ? { reason: settledReason } : {}),
      ...(partial && approved ? {
        partialApproval: { changes: partial.changes, fields: partial.fields, approved, confirmed },
      } : {}),
    });
    return null;
  },
});

/** The user's answer to an approval card. Approving queues the continuation
 *  turn that runs the call: it starts now if the chat is idle, or the moment
 *  the current reply settles. Denying just closes the card. */
export const decideApproval = mutation({
  args: {
    approvalId: v.id("agentApprovals"),
    decision: v.union(v.literal("approved"), v.literal("denied")),
  },
  handler: (ctx, { approvalId, decision }) => decideApprovalInChat(ctx, approvalId, decision),
});

export async function decideApprovalInChat(
  ctx: MutationCtx,
  approvalId: Id<"agentApprovals">,
  decision: "approved" | "denied",
  fieldSelection?: { names: string[]; schemaAccepts: (schema: string, input: unknown) => boolean },
): Promise<{ status: "approved" | "denied" | "cancelled" | "expired" }> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in to answer this.");
  const row = await ctx.db.get(approvalId);
  if (!row || row.userId !== identity.subject) {
    throw new ConvexError("That approval request doesn't exist.");
  }
  if (row.status === "revoked") {
    throw new ConvexError("This request was cancelled. Ask the agent again.");
  }
  if (row.status !== "pending") {
    throw new ConvexError("You already answered this one.");
  }
  // The card must still be where it was raised: in this chat, on its reply.
  const message = await ctx.db.get(row.assistantId);
  const thread = await ctx.db.get(row.threadId);
  const card = cardOf(message, row._id);
  if (
    !thread ||
    !message ||
    message.threadId !== row.threadId ||
    !card
  ) {
    throw new ConvexError("That approval request doesn't exist anymore.");
  }
  const now = Date.now();
  if (now - row.createdAt > PENDING_TTL_MS) {
    await revoke(ctx, row, "expired");
    return { status: "expired" };
  }
  if (decision === "denied") {
    await ctx.db.patch(approvalId, { status: "denied", decidedAt: now });
    await patchCard(ctx, row, { decision });
    return { status: "denied" };
  }
  const used = await approvalsWith(ctx, row.threadId, "used");
  const problem = await deadReason(ctx, row, used);
  if (problem) {
    await revoke(ctx, row, "cancelled", problem);
    return { status: "cancelled" };
  }
  const partial = row.partialApproval;
  let selection: PartialSnapshot["selection"];
  if (partial) {
    if (!fieldSelection) throw new ConvexError("Choose the changes on this card before approving.");
    const answer = selectPartialApproval(partial, row.arguments, fieldSelection.names, fieldSelection.schemaAccepts);
    if ("refused" in answer) {
      await revoke(ctx, row, "cancelled", answer.refused);
      return { status: "cancelled" };
    }
    selection = answer;
    if (!card.repeat && hasRun(used, { ...row, arguments: answer.arguments })) {
      await revoke(
        ctx, row, "cancelled",
        "This exact selection was already approved. Ask for just these changes if you want to repeat them.",
      );
      return { status: "cancelled" };
    }
  } else if (fieldSelection) {
    throw new ConvexError("This card does not accept a selection of fields.");
  }
  // Chats from before this rule can hold two cards for one action.
  await closeOtherCards(ctx, row.threadId, row, ON_ANOTHER_CARD, row._id);
  const userName = await displayNameFromIdentity(ctx);
  await ctx.db.patch(approvalId, {
    status: "approved",
    decidedAt: now,
    continuation: "queued",
    ...(userName ? { userName } : {}),
    ...(partial && selection ? { partialApproval: { ...partial, selection } } : {}),
  });
  await patchCard(ctx, row, {
    decision,
    expiresAt: now + APPROVAL_TTL_MS,
    ...(partial && selection ? {
      partialApproval: { changes: partial.changes, fields: partial.fields, approved: selection.fields },
    } : {}),
  });
  // Starts the continuation now if nothing is generating; otherwise the
  // settle of the current reply does (messageQueue.ts).
  await drainQueuedMessages(ctx, row.threadId);
  return { status: "approved" };
}

/** Whether the reply tried the approved call and the app didn't answer. FES AI
 *  asks an app for its tools first, so the approval wasn't used yet. */
function couldNotReach(reply: Doc<"messages"> | null, row: Doc<"agentApprovals">) {
  return (reply?.phases ?? []).some((phase) => {
    if (phase.kind !== "mcp" || phase.server !== row.integration || phase.tool !== row.tool) return false;
    const failure = readMcpFailure(phase.error ?? "");
    return failure !== undefined && isUnreached(failure);
  });
}

/** Close every approval whose own reply ended without making the call. */
async function closeUnusedApprovals(ctx: MutationCtx, threadId: Id<"threads">) {
  const approved = await ctx.db
    .query("agentApprovals")
    .withIndex("by_thread_and_status", (q) =>
      q.eq("threadId", threadId).eq("status", "approved"),
    )
    .collect();
  for (const row of approved) {
    const streamId = row.continuationStreamId;
    if (!streamId) continue;
    const reply = await ctx.db
      .query("messages")
      .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
      .first();
    if (LIVE_ASSISTANT_STATUSES.has(reply?.status ?? "")) continue;
    // A sign-in that expired is often only noticed by the reply that needed it.
    const server = row.serverId ? await ctx.db.get(row.serverId) : null;
    const expired = server?.authExpiredAt ? signInAgain(row.integration) : null;
    const problem = await approvalBindingProblem(ctx, row);
    const aiOff = appsWithAiOff(reply?.phases).includes(row.integration) ? aiOffSentence(row.integration) : null;
    const unreached = couldNotReach(reply, row)
      ? `${row.integration} couldn't be reached. ${ASK_AGAIN}`
      : null;
    await revoke(ctx, row, "cancelled", problem ?? expired ?? aiOff ?? unreached ?? REPLY_ENDED);
  }
}

/**
 * Close the approvals whose replies are over, then start the continuation
 * turn for an approved call, if one is queued and the thread is idle. Called
 * first by every settle (drainQueuedMessages).
 * An approval whose agent, server or chat changed, or that lapsed while
 * waiting, is voided here and never starts a turn. Returns whether a turn
 * started.
 */
export async function drainApprovalContinuation(
  ctx: MutationCtx,
  threadId: Id<"threads">,
): Promise<boolean> {
  await closeUnusedApprovals(ctx, threadId);
  const queued = await ctx.db
    .query("agentApprovals")
    .withIndex("by_thread_continuation", (q) =>
      q.eq("threadId", threadId).eq("continuation", "queued"),
    )
    .take(MATCH_LIMIT);
  if (queued.length === 0) return false;
  if (await isThreadRunning(ctx, threadId)) return false;
  const now = Date.now();
  for (const row of queued) {
    if (row.status !== "approved" || row.decidedAt === undefined) {
      await ctx.db.patch(row._id, { continuation: undefined });
      continue;
    }
    if (now - row.decidedAt > APPROVAL_TTL_MS) {
      await revoke(ctx, row, "expired");
      continue;
    }
    const problem = await approvalBindingProblem(ctx, row);
    if (problem) {
      await revoke(ctx, row, "cancelled", problem);
      continue;
    }
    // Access re-check when the continuation would start: a removed member's
    // approval is voided instead of starting a turn.
    if (!(await isStillAllowed(ctx, row.userId))) {
      await revoke(ctx, row, "cancelled");
      continue;
    }
    const thread = await ctx.db.get(threadId);
    if (!thread) return false;
    await ctx.db.patch(row._id, { continuation: undefined });
    // The model that asked can make the call. The chat's own may not: it could
    // be on the Image model by now, which only paints.
    const asked = await ctx.db.get(row.assistantId);
    const sent = asked && asSent(asked);
    const model = sent?.model ?? thread.model ?? "Auto";
    const actions =
      cardOf(asked, row._id)?.actions ??
      describeGatedCall({ name: row.integration }, row.tool, row.arguments).actions;
    await ctx.db.patch(threadId, { updatedAt: now });
    const turn = await appendUserTurn(ctx, {
      threadId,
      userId: row.userId,
      // For people. The model reads the exact call instead (inference.ts).
      content: row.partialApproval?.selection
        ? approvedLine([`Run the selected changes on ${row.integration}`], row.integration)
        : approvedLine(actions, row.integration),
      attachments: undefined,
      mentions: undefined,
      skillMentions: undefined,
      options: { thinking: false, search: false, model },
      model,
      userName: row.userName,
      now,
      approvalId: row._id,
      ownKey: sent?.ownKey,
      appRecordThreadId: asked?.appRecordThreadId,
      ...(sent?.companyKey === undefined ? {} : { companyKey: sent.companyKey }),
    });
    // Bound to this exact stream: a retried or edited reply gets a new one.
    await ctx.db.patch(row._id, { continuationStreamId: turn.streamId });
    return true;
  }
  return false;
}

/** What a reply has to know about the cards still open, or approved and not
 *  used, that the chat's messages don't tell it:
 *  - `dead`: the ones that can't run any more, and why, so it asks again
 *    instead of pointing the person to a card that only cancels.
 *  - `leftOut`: the ones on messages from before `sentFrom`, the first one the
 *    model is sent. A summary covers them, or the chat is too long to send
 *    whole. An approved action only runs with its exact arguments, which are
 *    nowhere else. */
export async function openApprovals(
  ctx: QueryCtx,
  threadId: Id<"threads">,
  sentFrom: number,
) {
  const dead = new Map<string, string>();
  const leftOut: MessagePhase[] = [];
  const open = [
    ...(await approvalsWith(ctx, threadId, "pending")),
    ...(await approvalsWith(ctx, threadId, "approved")),
  ];
  const used = open.length > 0 ? await approvalsWith(ctx, threadId, "used") : [];
  for (const row of open) {
    const reason = await deadReason(ctx, row, used);
    if (reason) dead.set(row._id, reason);
    const message = await ctx.db.get(row.assistantId);
    const card = cardOf(message, row._id);
    if (card && message && message.createdAt < sentFrom) leftOut.push(card);
  }
  return { dead, leftOut };
}

/** Kept for continuations scheduled before the durable queue existed. */
export const continueAfterApproval = internalMutation({
  args: { approvalId: v.id("agentApprovals"), userName: v.optional(v.string()) },
  handler: async (ctx, { approvalId }) => {
    const row = await ctx.db.get(approvalId);
    if (!row) return null;
    await drainQueuedMessages(ctx, row.threadId);
    return null;
  },
});

/** Whether an approved call with no result on its card may have been sent, or
 *  may still be. A copy of that card (threads.ts branchThread) is never told
 *  the outcome, so it must not say nothing was sent while this is true. */
export async function approvedCallMayBeSent(
  ctx: MutationCtx,
  approvalId: string | undefined,
): Promise<boolean> {
  const id = approvalId ? ctx.db.normalizeId("agentApprovals", approvalId) : null;
  const row = id ? await ctx.db.get(id) : null;
  // Used means it reached the call. A row pruned with no result was used too:
  // pruning marks the cards of unused ones expired.
  if (!row || row.status === "used") return true;
  if (row.status !== "approved") return false;
  // Not used yet: only the reply it waits for, or started, can still use it.
  return row.continuation === "queued" || (await isThreadRunning(ctx, row.threadId));
}

async function approvalsInThread(ctx: MutationCtx, threadId: Id<"threads">) {
  return await ctx.db
    .query("agentApprovals")
    .withIndex("by_thread_and_status", (q) => q.eq("threadId", threadId))
    .collect();
}

/** Every approval row in a thread goes when the thread is deleted, purged
 *  or locked: they hold plaintext tool arguments. */
export async function deleteApprovalsForThread(ctx: MutationCtx, threadId: Id<"threads">) {
  for (const row of await approvalsInThread(ctx, threadId)) await ctx.db.delete(row._id);
}

/** The chat was rolled back and these messages are gone. A card that went with
 *  them can't be approved, and one whose approved reply went closes. What
 *  already ran stays on record until the ledger is cleared, so asking for it
 *  again still warns. */
export async function rollBackApprovals(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  removed: ReadonlySet<string>,
) {
  for (const row of await approvalsInThread(ctx, threadId)) {
    if (row.status !== "used" && removed.has(row.assistantId)) await ctx.db.delete(row._id);
  }
  await closeUnusedApprovals(ctx, threadId);
}

/** Drop rows that can no longer be answered or used. Open cards among them
 *  are marked expired so nobody clicks a dead button. */
export const pruneExpiredApprovals = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, { now }) => {
    const cutoff = (now ?? Date.now()) - APPROVAL_RETENTION_MS;
    const rows = await ctx.db
      .query("agentApprovals")
      .withIndex("by_created_at", (q) => q.lt("createdAt", cutoff))
      .take(PRUNE_BATCH);
    for (const row of rows) {
      if (row.status === "pending" || row.status === "approved") {
        await patchCard(ctx, row, { outcome: "expired" });
      }
      await ctx.db.delete(row._id);
    }
    return { deleted: rows.length, more: rows.length === PRUNE_BATCH };
  },
});
