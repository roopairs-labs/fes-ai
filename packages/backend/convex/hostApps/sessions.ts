import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { mutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import { membershipError } from "../membership/guard";
import { hostApps } from "./config";
import { hostSessionOf, isOver } from "./sessionState";

/* Ties a sign-in that a pass opened to the Clerk session that came out of it.
   The page does this at once (begin). Clerk's own word that a session was made
   does it too (noticeNew), so a page that keeps quiet about it gains nothing. */

/** How long Clerk takes the ticket: TICKET_SECONDS in the web app's
 *  lib/host-app/ticket-cookie.ts. */
const TICKET_MS = 120_000;
/** Clerk's clock and ours may differ by this much. */
const CLOCK_MS = 10_000;

/** `fresh`: the ticket has just made this session. Otherwise the person was
 *  signed in already, and the answer says whether that session can stay. */
export const begin = mutation({
  args: { arrival: v.id("hostSessions"), fresh: v.boolean() },
  returns: v.union(v.literal("ready"), v.literal("sign in again"), v.literal("refused")),
  handler: async (ctx, { arrival: arrivalId, fresh }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || identity.sts === "pending" || identity.act != null) throw membershipError("NOT_SIGNED_IN");
    const { sid } = identity;
    const arrival = await ctx.db.get(arrivalId);
    if (!arrival || arrival.userId !== identity.subject || typeof sid !== "string") return "refused";
    if (await isOver(ctx, arrival, { exact: true })) return "refused";

    const current = await hostSessionOf(ctx, identity);
    if (fresh && !current) {
      if (arrival.sessionId !== undefined) return "refused";
      await ctx.db.patch(arrivalId, { sessionId: sid });
      return "ready";
    }
    /* Their own sign-in stays their own. */
    if (!current) return "ready";
    if (current._id === arrivalId) return "ready";
    const isSame = current.issuer === arrival.issuer && current.company === arrival.company;
    if (!isSame || (await isOver(ctx, current, { exact: true }))) return "sign in again";
    await ctx.db.patch(current._id, {
      passMadeAt: Math.max(current.passMadeAt, arrival.passMadeAt),
      until: Math.max(current.until, arrival.until),
    });
    return "ready";
  },
});

/** The app whose session the caller had, now that it has ended. */
export async function endedHostApp(ctx: QueryCtx): Promise<string | null> {
  const identity = await ctx.auth.getUserIdentity();
  const session = identity && (await hostSessionOf(ctx, identity));
  if (!session || !(await isOver(ctx, session, { exact: false }))) return null;
  return hostApps().find(({ issuer }) => issuer === session.issuer)?.name ?? "the app you came from";
}

/** Clerk says that this person has a new session. One made while a ticket of
 *  theirs could still be used counts as opened by it. Clerk doesn't say how a
 *  session was made, so that also takes in a sign-in of their own during those
 *  two minutes. */
export async function noticeNew(
  ctx: MutationCtx,
  { sessionId, userId, createdAt }: { sessionId: string; userId: string; createdAt: number },
): Promise<void> {
  const known = await ctx.db
    .query("hostSessions")
    .withIndex("by_sessionId", (q) => q.eq("sessionId", sessionId))
    .first();
  if (known) return;
  const arrival = await ctx.db
    .query("hostSessions")
    .withIndex("by_userId_and_openedAt", (q) =>
      q
        .eq("userId", userId)
        .gte("openedAt", createdAt - TICKET_MS - CLOCK_MS)
        .lte("openedAt", createdAt + CLOCK_MS),
    )
    .order("desc")
    .first();
  if (!arrival) return;
  if (arrival.sessionId === undefined) await ctx.db.patch(arrival._id, { sessionId });
  else await openAnother(ctx, arrival, sessionId);
}

async function openAnother(
  ctx: MutationCtx,
  { _id, _creationTime, ...arrival }: Doc<"hostSessions">,
  sessionId: string,
): Promise<void> {
  const hostSessionId = await ctx.db.insert("hostSessions", { ...arrival, sessionId });
  if (arrival.endedAt === undefined) {
    await ctx.scheduler.runAt(arrival.until, internal.hostApps.endings.endIfNotRenewed, { hostSessionId });
  }
}
