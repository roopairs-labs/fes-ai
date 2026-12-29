import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import { v } from "convex/values";

import { cancelOpenApprovals } from "../agentApprovals";
import { components, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { drainQueuedMessages } from "../messageQueue";
import { LIVE_ASSISTANT_STATUSES } from "../turns";
import { settledPhases } from "../validators";
import { hostApps } from "./config";
import { companyState, lastsUntil } from "./sessionState";
import { endedSessionOf, hostSessionsBehind } from "./work";

/* Ending the sessions a host app's passes opened. The access checks refuse an
   ended session by themselves. This also stops what it had going. Chats stay as
   they are. */

const SESSIONS_AT_ONCE = 50;
const WORK_AT_ONCE = 20;

const streaming = new PersistentTextStreaming(components.persistentTextStreaming);

export type WhyEnded = "AI turned off" | "not renewed" | "link removed" | "the app refused a call";

export async function endSession(ctx: MutationCtx, session: Doc<"hostSessions">, why: WhyEnded): Promise<void> {
  if (session.endedAt !== undefined) return;
  await ctx.db.patch(session._id, { endedAt: Date.now(), endedWhy: why });
  console.log("[host apps] session ended", { issuer: session.issuer, why });
  await ctx.scheduler.runAfter(0, internal.hostApps.endings.stopWork, { hostSessionId: session._id, cursor: null });
}

/** Ends the company's sessions from passes made up to `madeUntil`. */
export const endCompany = internalMutation({
  args: { issuer: v.string(), company: v.string(), madeUntil: v.number(), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { cursor, ...which }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("hostSessions")
      .withIndex("by_issuer_and_company_and_endedAt", (q) =>
        q.eq("issuer", which.issuer).eq("company", which.company).eq("endedAt", undefined),
      )
      .paginate({ cursor, numItems: SESSIONS_AT_ONCE });
    for (const session of page) {
      if (session.passMadeAt <= which.madeUntil) await endSession(ctx, session, "AI turned off");
    }
    if (!isDone) await ctx.scheduler.runAfter(0, internal.hostApps.endings.endCompany, { ...which, cursor: continueCursor });
    return null;
  },
});

/** Runs when a session's time is up, and again later if it got more. */
export const endIfNotRenewed = internalMutation({
  args: { hostSessionId: v.id("hostSessions") },
  returns: v.null(),
  handler: async (ctx, { hostSessionId }) => {
    const session = await ctx.db.get(hostSessionId);
    if (!session || session.endedAt !== undefined) return null;
    const until = lastsUntil(session, await companyState(ctx, session));
    if (until <= Date.now()) await endSession(ctx, session, "not renewed");
    else await ctx.scheduler.runAt(until, internal.hostApps.endings.endIfNotRenewed, { hostSessionId });
    return null;
  },
});

/** Ends the open sessions of one of a host app's people, in one company or all. */
export async function endPerson(
  ctx: MutationCtx,
  { issuer, hostUserId, userId, company }: { issuer: string; hostUserId: string; userId: string; company?: string },
  why: WhyEnded,
): Promise<void> {
  const open = await ctx.db
    .query("hostSessions")
    .withIndex("by_userId_and_endedAt", (q) => q.eq("userId", userId).eq("endedAt", undefined))
    .collect();
  for (const session of open) {
    if (session.issuer !== issuer || session.hostUserId !== hostUserId) continue;
    if (company === undefined || session.company === company) await endSession(ctx, session, why);
  }
}

/** A connected app refused a call because AI is off in it. When that app also
 *  opened the session the reply came from, the person's sessions there end. */
export const appSaidOff = internalMutation({
  args: { streamId: v.string(), serverId: v.id("mcpServers") },
  returns: v.null(),
  handler: async (ctx, { streamId, serverId }) => {
    const server = await ctx.db.get(serverId);
    if (!server) return null;
    for (const session of await hostSessionsBehind(ctx, streamId)) {
      const app = hostApps().find(({ issuer }) => issuer === session.issuer);
      if (app?.mcpUrl === server.url) await endPerson(ctx, session, "the app refused a call");
    }
    return null;
  },
});

/** Stops the replies an ended session left running, the latest first, and
 *  closes the approvals they were waiting for. */
export const stopWork = internalMutation({
  args: { hostSessionId: v.id("hostSessions"), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { hostSessionId, cursor }) => {
    const session = await ctx.db.get(hostSessionId);
    if (!session) return null;
    const { page, isDone, continueCursor } = await ctx.db
      .query("hostSessionWork")
      .withIndex("by_hostSessionId", (q) => q.eq("hostSessionId", hostSessionId))
      .order("desc")
      .paginate({ cursor, numItems: WORK_AT_ONCE });
    for (const { work } of page) await stopReply(ctx, work, session);
    if (!isDone) await ctx.scheduler.runAfter(0, internal.hostApps.endings.stopWork, { hostSessionId, cursor: continueCursor });
    return null;
  },
});

/** The same for a reply that found out by itself. False when it isn't one of
 *  an ended session. */
export const stopIfOver = internalMutation({
  args: { streamId: v.string(), written: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { streamId, written }) => {
    const ended = await endedSessionOf(ctx, streamId);
    if (ended) await stopReply(ctx, streamId, ended, written);
    return ended !== null;
  },
});

/** Settles a reply that an ended session started, and keeps what it had written. */
export async function stopReply(
  ctx: MutationCtx,
  streamId: string,
  { issuer }: Doc<"hostSessions">,
  written?: string,
): Promise<void> {
  const reply = await ctx.db
    .query("messages")
    .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
    .first();
  if (!reply) return;
  const app = hostApps().find((entry) => entry.issuer === issuer)?.name ?? "another app";
  await cancelOpenApprovals(ctx, reply, `The session from ${app} that asked for this has ended.`);
  if (!LIVE_ASSISTANT_STATUSES.has(reply.status ?? "")) return;
  const text = written ?? (await streaming.getStreamBody(ctx, streamId as StreamId)).text;
  await ctx.db.patch(reply._id, {
    status: "complete",
    content: [text.trimEnd(), `Your session from ${app} has ended, so I stopped here.`].filter(Boolean).join("\n\n"),
    phases: settledPhases(reply.phases),
    updatedAt: Date.now(),
  });
  await drainQueuedMessages(ctx, reply.threadId);
}
