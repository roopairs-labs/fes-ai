import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, mutation, type MutationCtx } from "../_generated/server";
import { activeMembershipFor, isAccountDeleted, isPlatformAdminUserId } from "../membership/guard";
import { siteUrl } from "../site";
import { hostApps } from "./config";
import { checkPass } from "./pass";
import { countRefusal } from "./refusals";
import { companyState, SESSION_MS } from "./sessionState";

/* Whether a pass from a host app signs someone in, and whom. The web app asks
   (apps/v2/app/host-sign-in/route.ts) and then has Clerk start the session. The
   pass is the credential, so whoever calls this without a good one learns
   nothing. */

/** Used passes stay on record this long after they expired. */
const KEEP_USED_MS = 60 * 60 * 1000;
const PRUNE_BATCH = 500;

export const redeem = mutation({
  args: { pass: v.string(), origin: v.string() },
  returns: v.union(
    v.object({ status: v.literal("accepted"), userId: v.string(), app: v.string(), arrival: v.id("hostSessions") }),
    v.object({ status: v.union(v.literal("off"), v.literal("refused"), v.literal("too many")) }),
  ),
  handler: async (ctx, { pass, origin }) => {
    const apps = hostApps();
    if (apps.length === 0) return { status: "off" as const };

    const now = Date.now();
    const refuse = async (why: string, issuer?: string) => {
      const counted = await countRefusal(ctx, { issuer, why, now });
      return { status: counted ? ("refused" as const) : ("too many" as const) };
    };

    const checked = await checkPass(pass, { apps, origin, audience: siteUrl(), now });
    if (!checked.ok) return await refuse(checked.why, checked.issuer);
    const { app, hostUserId, company, passId, issuedAt, expiresAt } = checked;
    const { issuer } = app;

    /* In the same transaction as everything below, so the same pass in two tabs
       signs in one of them. */
    const used = await ctx.db
      .query("usedHostPasses")
      .withIndex("by_issuer_and_passId", (q) => q.eq("issuer", issuer).eq("passId", passId))
      .first();
    if (used) return await refuse("already used", issuer);
    await ctx.db.insert("usedHostPasses", { issuer, passId, expiresAt });

    const link = await ctx.db
      .query("hostAppLinks")
      .withIndex("by_issuer_and_hostUserId", (q) => q.eq("issuer", issuer).eq("hostUserId", hostUserId))
      .unique();
    if (!link) return await refuse("no link", issuer);
    const problem = await accountProblem(ctx, link.userId);
    if (problem) return await refuse(problem, issuer);
    const state = await companyState(ctx, { issuer, company });
    if (issuedAt <= (state?.offAt ?? 0)) return await refuse("made before AI was turned off", issuer);

    const { userId } = link;
    const until = issuedAt + SESSION_MS;
    const session = { issuer, company, hostUserId, userId, openedAt: now, passMadeAt: issuedAt, until };
    const arrival = await ctx.db.insert("hostSessions", session);
    await ctx.scheduler.runAt(until, internal.hostApps.endings.endIfNotRenewed, { hostSessionId: arrival });
    return { status: "accepted" as const, userId, app: app.name, arrival };
  },
});

/** Why this account can't be used through a host app, or null. Our own staff
 *  can't: a host app's key would then reach every workspace. */
export async function accountProblem(ctx: MutationCtx, userId: string): Promise<string | null> {
  if (await isAccountDeleted(ctx, userId)) return "deleted account";
  const seat = await activeMembershipFor(ctx, userId);
  if (!seat) return "no active seat";
  const workspace = await ctx.db.get(seat.workspaceId);
  return isPlatformAdminUserId(userId) || workspace?.kind === "platform" ? "our own staff" : null;
}

export const pruneUsed = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const old = await ctx.db
      .query("usedHostPasses")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", Date.now() - KEEP_USED_MS))
      .take(PRUNE_BATCH);
    for (const row of old) await ctx.db.delete(row._id);
    return old.length;
  },
});
