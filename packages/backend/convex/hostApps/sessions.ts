import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { mutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import { membershipError } from "../membership/guard";
import { hostApps } from "./config";
import { hostPerson, hostSessionOf, isOver, isOwn, isUnknown } from "./sessionState";

/* Tells a session that a pass opened from the person's own. Clerk doesn't say how
   a session was made, so from their first ticket on, each one has to be known:

   - The ones they had before the ticket are their own (expectTicket).
   - The one the ticket made is tied to it by the page, at once (begin).
   - Clerk's webhook tells us of the others (noticeNew).

   Until then it is refused (sessionState.ts), so a page that keeps quiet about
   its session gains nothing. */

/** How long after expectTicket a session can still come from the ticket: the 30
 *  seconds our web app lets Clerk take to make it, and the 120 it lasts
 *  (lib/host-app/ticket-cookie.ts there). */
const TICKET_MS = 150_000;
/** Clerk's clock and ours may differ by this much. */
const CLOCK_MS = 10_000;
const MAX_SESSIONS = 500;

/** Our web app calls this before it has Clerk make the ticket, with the sessions
 *  Clerk says the person has. It works once for each used pass. The browser
 *  hears of `arrival` only later. Whoever trades a pass here by themselves gets
 *  no ticket, and can't make a session count as their own that didn't before. */
export const expectTicket = mutation({
  args: { arrival: v.id("hostSessions"), sessionIds: v.array(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { arrival: arrivalId, sessionIds }) => {
    const arrival = await ctx.db.get(arrivalId);
    if (!arrival || arrival.ticketAt !== undefined || sessionIds.length > MAX_SESSIONS) return false;
    if (await isOver(ctx, arrival)) return false;
    await ctx.db.patch(arrivalId, { ticketAt: Date.now() });

    const { userId } = arrival;
    const person = await hostPerson(ctx, userId);
    if (!person) await ctx.db.insert("hostPeople", { userId, ownSessions: sessionIds });
    else await ctx.db.patch(person._id, { ownSessions: person.ownSessions.filter((id) => sessionIds.includes(id)) });
    return true;
  },
});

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
    if (arrival.ticketAt === undefined || (await isOver(ctx, arrival))) return "refused";

    const current = await hostSessionOf(ctx, identity);
    const own = !current && isOwn(await hostPerson(ctx, arrival.userId), sid);
    if (fresh && !current && !own) {
      if (arrival.sessionId !== undefined) return "refused";
      await ctx.db.patch(arrivalId, { sessionId: sid });
      return "ready";
    }
    /* Their own sign-in stays their own. */
    if (!current) return "ready";
    if (current._id === arrivalId) return "ready";
    const isSame = current.issuer === arrival.issuer && current.company === arrival.company;
    if (!isSame || (await isOver(ctx, current))) return "sign in again";
    await ctx.db.patch(current._id, {
      passMadeAt: Math.max(current.passMadeAt, arrival.passMadeAt),
      until: Math.max(current.until, arrival.until),
    });
    return "ready";
  },
});

/** Why the caller's session doesn't count, when that has to do with a host app:
 *  it has ended, or we haven't heard yet whose it is. */
export async function hostSessionProblem(
  ctx: QueryCtx,
): Promise<{ endedHostApp: string } | { checkingSession: true } | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  const session = await hostSessionOf(ctx, identity);
  if (!session) return (await isUnknown(ctx, identity)) ? { checkingSession: true } : null;
  if (!(await isOver(ctx, session))) return null;
  const app = hostApps().find(({ issuer }) => issuer === session.issuer);
  return { endedHostApp: app?.name ?? "the app you came from" };
}

/** Clerk says that this person has a new session. One made while no ticket of
 *  theirs could be used is their own. One made while a single ticket could be
 *  used counts as opened by it, which also takes in a sign-in of their own during
 *  those minutes. With more than one it could be from any of them, so it stays
 *  unknown, and refused, until its page has said which (begin). */
export async function noticeNew(
  ctx: MutationCtx,
  { sessionId, userId, createdAt }: { sessionId: string; userId: string; createdAt: number },
): Promise<void> {
  const person = await hostPerson(ctx, userId);
  /* Nobody without one has had a ticket. */
  if (!person || isOwn(person, sessionId)) return;
  const known = await ctx.db
    .query("hostSessions")
    .withIndex("by_sessionId", (q) => q.eq("sessionId", sessionId))
    .first();
  if (known) return;
  const arrivals = await ctx.db
    .query("hostSessions")
    .withIndex("by_userId_and_ticketAt", (q) =>
      q
        .eq("userId", userId)
        .gte("ticketAt", createdAt - TICKET_MS - CLOCK_MS)
        .lte("ticketAt", createdAt + CLOCK_MS),
    )
    .collect();
  const [arrival] = arrivals;
  if (!arrival) {
    const ownSessions = [...person.ownSessions, sessionId].slice(-MAX_SESSIONS);
    return await ctx.db.patch(person._id, { ownSessions });
  }
  if (arrivals.some((other) => !isSameTicket(arrival, other))) return;
  if (arrival.sessionId === undefined) await ctx.db.patch(arrival._id, { sessionId });
  else await openAnother(ctx, arrival, sessionId);
}

/** openAnother copies a row, and the copy is about the same ticket. */
const isSameTicket = (one: Doc<"hostSessions">, other: Doc<"hostSessions">): boolean =>
  one.ticketAt === other.ticketAt && one.issuer === other.issuer && one.company === other.company;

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
