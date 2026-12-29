import { v } from "convex/values";

import { internalMutation, type MutationCtx } from "../_generated/server";
import { appError } from "../membership/guard";
import { hostApps } from "./config";
import { endPerson } from "./endings";
import { accountProblem } from "./signIn";

/* Which FES AI account belongs to which user of a host app. An operator makes a
   link by hand, once they know that both are the same person:
   `bunx convex run hostApps/links:link '{"issuer": ..., "hostUserId": ..., "userId": ...}'` */

const linkFields = { issuer: v.string(), hostUserId: v.string() };

const findLink = (ctx: MutationCtx, { issuer, hostUserId }: { issuer: string; hostUserId: string }) =>
  ctx.db
    .query("hostAppLinks")
    .withIndex("by_issuer_and_hostUserId", (q) => q.eq("issuer", issuer).eq("hostUserId", hostUserId))
    .unique();

export const link = internalMutation({
  args: { ...linkFields, userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { issuer, hostUserId, userId }) => {
    if (!hostApps().some((app) => app.issuer === issuer)) {
      throw appError("UNKNOWN_HOST_APP", "No app with this issuer is in FES_HOST_APPS.");
    }
    const problem = await accountProblem(ctx, userId);
    if (problem) throw appError("ACCOUNT_NOT_LINKABLE", `This account can't be linked: ${problem}.`);
    const existing = await findLink(ctx, { issuer, hostUserId });
    if (existing?.userId === userId) return null;
    if (existing) {
      throw appError("ALREADY_LINKED", "This user of the host app is linked to another account. Unlink that one first.");
    }
    await ctx.db.insert("hostAppLinks", { issuer, hostUserId, userId, createdAt: Date.now() });
    return null;
  },
});

/** Whether there was a link to remove. Ends the sessions that came through it. */
export const unlink = internalMutation({
  args: linkFields,
  returns: v.boolean(),
  handler: async (ctx, person) => {
    const existing = await findLink(ctx, person);
    if (!existing) return false;
    await ctx.db.delete(existing._id);
    await endPerson(ctx, { ...person, userId: existing.userId }, "link removed");
    return true;
  },
});
