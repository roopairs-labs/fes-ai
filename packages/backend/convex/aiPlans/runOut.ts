import type { StreamId } from "@convex-dev/persistent-text-streaming";
import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";
import { v } from "convex/values";

import { components } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import { resetUsageFunding } from "../billing/usageFunding";
import { billingWorkspaceAtSend } from "../billing/workspace";
import { isOpenAttempt } from "../inference/replyAttempt";
import { isStillAllowed, mutation, query, requireUserId } from "../membership/guard";
import { isBeingDeleted } from "../sharing/threadAccess";
import { scheduleAssistantTurn } from "../turns";
import { companyKeyOn } from "../workspaceModelKeys/switch";
import { hasControls, workspaceAllows } from "./controls";
import { nextConnection, type Destination } from "./next";
import { connectionsOf, findOrder } from "./order";
import { connectionRef, runOutChoice, type ConnectionRef, type RunOutChoice } from "./tables";

/* What happens when the plan or key a reply runs on has nothing left. The
   person says which: ask them, use their next one, or use their credits. */

const persistentTextStreaming = new PersistentTextStreaming(components.persistentTextStreaming);

const billingOn = () => Boolean(process.env.AUTUMN_SECRET_KEY);

/** What Settings offers, and what's chosen. Null when there is nothing to
 *  choose: no plan or key that can run out, or only one thing to do about it. */
export const setting = query({
  args: {},
  handler: async (ctx): Promise<{ choice: RunOutChoice; offers: RunOutChoice[] } | null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const { subject: userId } = identity;
    const connections = await connectionsOf(ctx, userId);
    /* An OpenRouter key is one to move to, never one that moves a reply on. */
    if (!connections.some(({ provider }) => provider !== "openrouter")) return null;
    const offers: RunOutChoice[] = ["ask"];
    if (connections.length > 1) offers.push("next");
    if (billingOn()) offers.push("credits");
    if (offers.length === 1) return null;
    const saved = (await findOrder(ctx, userId))?.whenRunOut ?? "ask";
    return { choice: offers.includes(saved) ? saved : "ask", offers };
  },
});

export const choose = mutation({
  args: { choice: runOutChoice },
  handler: async (ctx, { choice }): Promise<null> => {
    const userId = await requireUserId(ctx);
    if (!hasControls(userId)) return null;
    const last = await findOrder(ctx, userId);
    if (last) await ctx.db.patch(last._id, { whenRunOut: choice });
    else await ctx.db.insert("aiPlanOrders", { userId, order: [], whenRunOut: choice });
    return null;
  },
});

async function hasShownAnything(ctx: MutationCtx, reply: Doc<"messages">, streamId: string) {
  if (reply.content || reply.phases?.length || reply.attachments?.length) return true;
  const body = await persistentTextStreaming.getStreamBody(ctx, streamId as StreamId);
  return body.text !== "";
}

/** Where the person's choice sends a reply now. Null means ask them. */
async function destination(
  ctx: QueryCtx,
  userId: string,
  reply: Doc<"messages">,
  ranOut: ConnectionRef[],
): Promise<Destination | { to: { kind: "credits" }; model: "Auto"; ownKey?: undefined } | null> {
  const choice = (await findOrder(ctx, userId))?.whenRunOut;
  if (choice === "next") return await nextConnection(ctx, userId, { model: reply.model, ranOut });
  if (choice === "credits" && billingOn()) return { to: { kind: "credits" }, model: "Auto" };
  return null;
}

/** An approved action is held to the run it was approved for, so it comes along. */
async function moveApprovals(ctx: MutationCtx, reply: Doc<"messages">, from: string, to: string) {
  const approved = await ctx.db
    .query("agentApprovals")
    .withIndex("by_thread_and_status", (q) => q.eq("threadId", reply.threadId).eq("status", "approved"))
    .collect();
  for (const row of approved) {
    if (row.continuationStreamId === from) await ctx.db.patch(row._id, { continuationStreamId: to });
  }
}

/** Runs a reply again, on the same row, somewhere that has something left.
 *  Everything is read again here, in one transaction, so a Stop, a changed
 *  setting, a removed seat or a second run in between wins. False, with nothing
 *  written, when the reply stays as it is. */
export const move = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: v.string(),
    userName: v.optional(v.string()),
    ranOut: connectionRef,
  },
  returns: v.boolean(),
  handler: async (ctx, { assistantId, streamId, userName, ranOut }) => {
    const reply = await ctx.db.get(assistantId);
    if (!reply || !isOpenAttempt(reply, streamId)) return false;
    const { userId } = reply;
    /* A choice saved before plans and own keys were switched off counts for nothing. */
    if (!hasControls(userId)) return false;
    if (await hasShownAnything(ctx, reply, streamId)) return false;
    const thread = await ctx.db.get(reply.threadId);
    if (!thread || thread.lock || isBeingDeleted(thread)) return false;
    if (!(await isStillAllowed(ctx, userId)) || !(await workspaceAllows(ctx, userId))) return false;

    const allRanOut = [...(reply.switched?.ranOut ?? []), ranOut];
    const next = await destination(ctx, userId, reply, allRanOut);
    if (!next) return false;

    const now = Date.now();
    const newStreamId = await persistentTextStreaming.createStream(ctx);
    await ctx.db.patch(assistantId, {
      status: "streaming",
      streamId: newStreamId,
      model: next.model,
      ownKey: next.ownKey,
      billingWorkspaceId: await billingWorkspaceAtSend(ctx, userId),
      switched: {
        ranOut: allRanOut,
        to: next.to,
        sent: reply.switched?.sent ?? { model: reply.model, ownKey: reply.ownKey, companyKey: reply.companyKey },
        replaced: [...(reply.switched?.replaced ?? []), streamId],
      },
      // A reply that moved is never on the workspace's key. Written as
      // messages.ts writes it for "Use FES AI for this chat".
      ...(companyKeyOn() || reply.companyKey !== undefined ? { companyKey: null } : {}),
      usageCost: 0,
      ...resetUsageFunding,
      heartbeatAt: now,
      updatedAt: now,
    });
    await moveApprovals(ctx, reply, streamId, newStreamId);
    await scheduleAssistantTurn(ctx, { streamId: newStreamId, userId, userName });
    return true;
  },
});
