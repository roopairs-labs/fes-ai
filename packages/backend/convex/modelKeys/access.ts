import type { QueryCtx } from "../_generated/server";
import { assertStillAllowed, isAccountDeleted, membershipError } from "../membership/guard";

/** An action checks who is asking once, as it starts. Whatever it writes about
 *  their keys later goes through this, in the same transaction, in case their
 *  seat ended or their account was deleted since. */
export async function assertStillHere(ctx: QueryCtx, userId: string) {
  await assertStillAllowed(ctx, userId);
  if (await isAccountDeleted(ctx, userId)) throw membershipError("NOT_A_MEMBER");
}
