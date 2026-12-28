import type { MutationCtx } from "../_generated/server";
import { closeOAuthFlows } from "../mcpOAuthFlow";
import { removeRowWithProviderCleanup } from "./rows";
import { queueSignInRevoke } from "./signInRevoke";

/**
 * Ends every app connection a person has, because their seat ended: Composio
 * connections, the apps we connect to directly, and servers they added
 * themselves, with their saved keys. Runs inside the change that ends the seat
 * (membership/members.ts endSeat), so none of them can be used from then on.
 *
 * The rows go right here. What still has to happen at a provider is queued in
 * the same transaction and retried for about a day: Composio accounts are
 * revoked and then deleted (flow.runProviderCleanup), and a direct sign-in is
 * revoked before our copy of it goes (signInRevoke.ts). A saved key has no
 * standard way to be revoked, so it is only deleted.
 */
export async function endConnections(ctx: MutationCtx, userId: string): Promise<void> {
  const rows = await ctx.db
    .query("mcpServers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  for (const row of rows) {
    await closeOAuthFlows(ctx, row._id);
    await queueSignInRevoke(ctx, row);
    await removeRowWithProviderCleanup(ctx, row, true, { seatEnded: true });
  }
  // The console's tool scanner keeps a sign-in of its own for an hour.
  const scans = await ctx.db
    .query("integrationScanFlows")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  for (const scan of scans) await ctx.db.delete(scan._id);
}
