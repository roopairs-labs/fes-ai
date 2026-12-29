import type { UserIdentity } from "convex/server";

import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { hostApps } from "./config";

/* Whether a session that a host app's pass opened still counts. Every access
   check reads this (membership/guard.ts), so it stays small. */

/** How long a session lasts after the host app last vouched for it. */
export const SESSION_MS = 15 * 60 * 1000;

type Ctx = Pick<QueryCtx, "db"> | Pick<MutationCtx, "db">;

export const companyState = (ctx: Ctx, { issuer, company }: { issuer: string; company: string }) =>
  ctx.db
    .query("hostCompanies")
    .withIndex("by_issuer_and_company", (q) => q.eq("issuer", issuer).eq("company", company))
    .unique();

/** Someone a ticket was ever made for, or null. */
export const hostPerson = (ctx: Ctx, userId: string) =>
  ctx.db
    .query("hostPeople")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();

/** The row of the caller's session, or null when no pass is known to have opened it. */
export async function hostSessionOf(ctx: Ctx, { sid }: UserIdentity): Promise<Doc<"hostSessions"> | null> {
  if (typeof sid !== "string") return null;
  return await ctx.db
    .query("hostSessions")
    .withIndex("by_sessionId", (q) => q.eq("sessionId", sid))
    .first();
}

/** When the session ends if the host app says nothing more. */
export const lastsUntil = (session: Doc<"hostSessions">, state: Doc<"hostCompanies"> | null): number =>
  Math.max(session.until, (state?.onAt ?? 0) + SESSION_MS);

/** Whether this session has ended, by what the host app last said and by the
 *  clock. It never waits for endings.ts, which writes the end down later. An
 *  open page needs that write to notice that time is up: a query doesn't run
 *  again because time passes. */
export async function isOver(ctx: Ctx, session: Doc<"hostSessions">): Promise<boolean> {
  if (session.endedAt !== undefined) return true;
  if (!hostApps().some(({ issuer }) => issuer === session.issuer)) return true;
  const state = await companyState(ctx, session);
  return session.passMadeAt <= (state?.offAt ?? 0) || lastsUntil(session, state) <= Date.now();
}

/** Whether the caller's session could be from a ticket, and nobody has said yet
 *  which one it is. Also so for a token that doesn't say which session it's for. */
export async function isUnknown(ctx: Ctx, { sid, subject }: UserIdentity): Promise<boolean> {
  const person = await hostPerson(ctx, subject);
  return person !== null && !(typeof sid === "string" && isOwn(person, sid));
}

/** Whether Clerk has shown that this session isn't from a ticket. That never
 *  changes. */
export const isOwn = (person: Doc<"hostPeople"> | null, sessionId: string): boolean =>
  person !== null && person.ownSessions.includes(sessionId);

export async function isCallerOver(ctx: Ctx, identity: UserIdentity): Promise<boolean> {
  const session = await hostSessionOf(ctx, identity);
  return session ? await isOver(ctx, session) : await isUnknown(ctx, identity);
}
