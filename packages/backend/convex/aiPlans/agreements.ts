import { ConvexError } from "convex/values";

import type { MutationCtx, QueryCtx } from "../_generated/server";
import { planNotice } from "./notice";
import type { PlanOwner } from "./tables";

/* The saved "yes" to the notice (notice.ts). A sign-in only starts with one,
   and only a sign-in with one becomes a connection. It stays after a disconnect
   and after a seat ends, and goes with the account. */

/** Refuses anything but the wording that is shown today. */
export function requireCurrentWording({ provider }: PlanOwner, wording: string) {
  if (wording !== planNotice(provider).version) {
    throw new ConvexError("The notice about connecting has changed. Reload the page and read it again.");
  }
}

function findAgreement(ctx: QueryCtx, { userId, provider }: PlanOwner, wording: string) {
  return ctx.db
    .query("aiPlanAgreements")
    .withIndex("by_userId_and_provider_and_wording", (q) =>
      q.eq("userId", userId).eq("provider", provider).eq("wording", wording),
    )
    .unique();
}

export async function hasAgreed(ctx: QueryCtx, owner: PlanOwner): Promise<boolean> {
  return (await findAgreement(ctx, owner, planNotice(owner.provider).version)) !== null;
}

/** Keeps when they first agreed to each wording. */
export async function saveAgreement(ctx: MutationCtx, owner: PlanOwner, wording: string) {
  requireCurrentWording(owner, wording);
  if (await findAgreement(ctx, owner, wording)) return;
  const { userId, provider } = owner;
  await ctx.db.insert("aiPlanAgreements", { userId, provider, wording, agreedAt: Date.now() });
}

/** For a deleted account only (membership/accountEvents.ts). */
export async function forgetAgreements(ctx: MutationCtx, userId: string) {
  for await (const { _id } of ctx.db
    .query("aiPlanAgreements")
    .withIndex("by_userId_and_provider_and_wording", (q) => q.eq("userId", userId))) {
    await ctx.db.delete(_id);
  }
}
