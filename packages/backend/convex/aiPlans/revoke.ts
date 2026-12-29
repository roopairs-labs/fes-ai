import { v } from "convex/values";

import { internal } from "../_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "../_generated/server";
import { providerFor } from "./switches";
import type { PlanOwner, SealedTokens } from "./tables";
import { unseal } from "./vault";

/* Asks a provider to revoke tokens that nobody will use: their connection is
   gone, or was before they came in. They wait
   in `aiPlanRevocations`, still encrypted, and are deleted once the provider
   has answered or after the last try. */

const RETRY_DELAYS_MS = [60_000, 10 * 60_000, 60 * 60_000];
/** A run that hasn't settled by then has died. */
const RUN_LOST_AFTER_MS = 5 * 60_000;
const SWEEP_LIMIT = 100;

/** In the transaction that deletes or turns down the tokens. Revoking the refresh token
 *  ends the sign-in it came from. */
export async function queueRevoke(
  ctx: MutationCtx,
  { userId, provider }: PlanOwner,
  { accessTokenCipher, refreshTokenCipher }: SealedTokens,
) {
  if (!providerFor(provider)?.revoke) return;
  const id = await ctx.db.insert("aiPlanRevocations", {
    userId,
    provider,
    ...(refreshTokenCipher
      ? { secret: "refresh" as const, tokenCipher: refreshTokenCipher }
      : { secret: "access" as const, tokenCipher: accessTokenCipher }),
    attempts: 0,
    nextAttemptAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.aiPlans.revoke.run, { id });
}

export const get = internalQuery({
  args: { id: v.id("aiPlanRevocations") },
  handler: async (ctx, { id }) => await ctx.db.get(id),
});

export const run = internalAction({
  args: { id: v.id("aiPlanRevocations") },
  handler: async (ctx, { id }): Promise<null> => {
    const row = await ctx.runQuery(internal.aiPlans.revoke.get, { id });
    if (!row) return null;
    const { provider, secret, tokenCipher, attempts } = row;
    const token = await unseal(row, secret, tokenCipher).catch(() => null);
    const revoke = providerFor(provider)?.revoke;
    /* Nothing to ask with, or nobody to ask, so trying again won't help. */
    const settled = token === null || !revoke || (await revoke(token, secret));
    await ctx.runMutation(internal.aiPlans.revoke.settle, { id, attempts, settled });
    return null;
  },
});

export const settle = internalMutation({
  args: { id: v.id("aiPlanRevocations"), attempts: v.number(), settled: v.boolean() },
  handler: async (ctx, { id, attempts, settled }): Promise<null> => {
    const row = await ctx.db.get(id);
    if (!row || row.attempts !== attempts) return null;
    const delay = settled ? undefined : RETRY_DELAYS_MS[attempts];
    if (delay === undefined) {
      if (!settled) console.warn("ai_plan_token_not_revoked", { provider: row.provider });
      await ctx.db.delete(id);
      return null;
    }
    await ctx.db.patch(id, { attempts: attempts + 1, nextAttemptAt: Date.now() + delay });
    await ctx.scheduler.runAfter(delay, internal.aiPlans.revoke.run, { id });
    return null;
  },
});

/** Starts the runs that died again (sweep.ts). */
export async function restartLostRevokes(ctx: MutationCtx) {
  const now = Date.now();
  const lost = await ctx.db
    .query("aiPlanRevocations")
    .withIndex("by_nextAttemptAt", (q) => q.lt("nextAttemptAt", now - RUN_LOST_AFTER_MS))
    .take(SWEEP_LIMIT);
  for (const { _id: id } of lost) {
    await ctx.db.patch(id, { nextAttemptAt: now });
    await ctx.scheduler.runAfter(0, internal.aiPlans.revoke.run, { id });
  }
}
