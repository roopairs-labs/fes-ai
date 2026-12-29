import type { MutationCtx, QueryCtx } from "../_generated/server";
import { holdOn } from "../aiPlans/controls";
import { activeMembershipFor } from "../membership/guard";
import type { CompanyKeyFunding } from "./tables";
import { companyKeyOn } from "./switch";

/* Which company key a reply is sent on. Chosen once, when the person sends,
   and kept with the message. A later save, removal or seat move does not
   move a reply that is waiting. While the switch is off this is undefined
   and the field is not written, so a release can still be reverted. A
   missing field is not a company key: a later retry does not pick one up.
   Once the switch is on, null means the same, and is what a fresh send
   stores when this reply is not on a company key. Their own key comes first,
   unless it is turned off (aiPlans/controls.ts). Does not open a cipher. */

const PROVIDER = "openrouter";

export async function companyKeyChoiceForSend(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<CompanyKeyFunding | undefined> {
  if (!companyKeyOn()) return undefined;
  const own = await ctx.db
    .query("userModelKeys")
    .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId).eq("provider", PROVIDER))
    .unique();
  if (own && !(await holdOn(ctx, userId, own))) return null;
  const seat = await activeMembershipFor(ctx, userId);
  if (!seat) return null;
  const [row] = await ctx.db
    .query("workspaceModelKeys")
    .withIndex("by_workspaceId_and_provider", (q) =>
      q.eq("workspaceId", seat.workspaceId).eq("provider", PROVIDER),
    )
    .take(1);
  if (!row) return null;
  return { workspaceId: seat.workspaceId, keyId: row._id };
}
