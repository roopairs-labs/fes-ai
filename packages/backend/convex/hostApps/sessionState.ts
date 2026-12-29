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

/** The row of the caller's session, or null when no pass opened it. */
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

/** Whether the caller's session has ended. A query runs again when the session's
 *  row changes, and not when time passes, so ending one always writes there
 *  (endings.ts). `exact` also reads the clock and the company. */
export async function isOver(ctx: Ctx, session: Doc<"hostSessions">, { exact }: { exact: boolean }): Promise<boolean> {
  if (session.endedAt !== undefined) return true;
  if (!hostApps().some(({ issuer }) => issuer === session.issuer)) return true;
  if (!exact) return false;
  const state = await companyState(ctx, session);
  return session.passMadeAt <= (state?.offAt ?? 0) || lastsUntil(session, state) <= Date.now();
}

export async function isCallerOver(ctx: Ctx, identity: UserIdentity, { exact }: { exact: boolean }): Promise<boolean> {
  const session = await hostSessionOf(ctx, identity);
  if (session) return await isOver(ctx, session, { exact });
  if (typeof identity.sid === "string") return false;
  /* A token that doesn't say which session it is for could be from one of these. */
  const any = await ctx.db
    .query("hostSessions")
    .withIndex("by_userId_and_openedAt", (q) => q.eq("userId", identity.subject))
    .first();
  return any !== null;
}
