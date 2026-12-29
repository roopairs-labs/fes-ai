import { v } from "convex/values";

import { internalQuery, type QueryCtx } from "../_generated/server";
import { activeMembershipFor } from "../membership/guard";
import { providersOn } from "../modelKeys/switches";
import { canConnect } from "./switches";
import { AI_PLAN_PROVIDERS } from "./tables";

/* What turns someone's own plan or key off without removing it: they paused
   it, or their workspace doesn't allow it for members. The server asks here
   before it uses one. */

export type Hold = "paused" | "workspace_off";

export const WORKSPACE_OFF_MESSAGE = "Your workspace turned off using your own AI plans and keys.";

/** Whether this person can bring anything beyond the OpenRouter key everyone
 *  could always save. Until they can, nothing here shows or has any effect. */
export const hasControls = (userId: string): boolean =>
  providersOn().length > 1 || AI_PLAN_PROVIDERS.some((provider) => canConnect({ userId, provider }));

/** Owners and admins are never held back by their own workspace's setting. */
export async function workspaceAllows(ctx: QueryCtx, userId: string): Promise<boolean> {
  if (!hasControls(userId)) return true;
  const seat = await activeMembershipFor(ctx, userId);
  if (seat?.role !== "member") return true;
  return (await ctx.db.get(seat.workspaceId))?.allowOwnConnections !== false;
}

/** Why a plan or key of this person's can't be used, or null while it can. */
export async function holdOn(
  ctx: QueryCtx,
  userId: string,
  row: { pausedAt?: number },
): Promise<Hold | null> {
  if (!hasControls(userId)) return null;
  if (!(await workspaceAllows(ctx, userId))) return "workspace_off";
  return row.pausedAt === undefined ? null : "paused";
}

/** For an action, before it asks a provider for anything. */
export const allowedByWorkspace = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<boolean> => await workspaceAllows(ctx, userId),
});
