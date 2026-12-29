import type { MutationCtx } from "../_generated/server";

/* Refused passes, counted per host app and minute. Past the limit a refusal
   writes nothing, neither here nor in the log. A good pass never gets here, so
   nobody can use this to keep a host app's people out. */

export const MAX_REFUSALS_PER_MINUTE = 30;
/** For passes that no host app has signed. */
const UNSIGNED = "";

/** Counts and logs one more. False when there have been too many. */
export async function countRefusal(
  ctx: MutationCtx,
  { issuer = UNSIGNED, why, now }: { issuer?: string; why: string; now: number },
): Promise<boolean> {
  const minute = Math.floor(now / 60_000);
  const row = await ctx.db
    .query("hostPassRefusals")
    .withIndex("by_issuer", (q) => q.eq("issuer", issuer))
    .unique();
  const count = row?.minute === minute ? row.count : 0;
  if (count >= MAX_REFUSALS_PER_MINUTE) return false;
  if (row) await ctx.db.patch(row._id, { minute, count: count + 1 });
  else await ctx.db.insert("hostPassRefusals", { issuer, minute, count: 1 });
  console.warn("[host apps] pass refused", { issuer: issuer || "not signed by a host app", why });
  return true;
}
