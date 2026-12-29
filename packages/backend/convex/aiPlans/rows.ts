import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { queueRevoke } from "./revoke";
import type { PlanOwner } from "./tables";

export function findConnection(ctx: QueryCtx, { userId, provider }: PlanOwner) {
  return ctx.db
    .query("aiPlanConnections")
    .withIndex("by_userId_and_provider", (q) =>
      q.eq("userId", userId).eq("provider", provider),
    )
    .unique();
}

export function findSignIn(ctx: QueryCtx, { userId, provider }: PlanOwner) {
  return ctx.db
    .query("aiPlanSignIns")
    .withIndex("by_userId_and_provider", (q) =>
      q.eq("userId", userId).eq("provider", provider),
    )
    .unique();
}

/** Deletes a connection, and has the provider revoke its tokens. */
export async function removeConnection(ctx: MutationCtx, row: Doc<"aiPlanConnections">) {
  if (row.state.kind === "connected") await queueRevoke(ctx, row, row.state);
  await ctx.db.delete(row._id);
}
