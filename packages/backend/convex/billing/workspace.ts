import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalQuery, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { activeMembershipFor, appError, roleAtLeast, signedInIdentity } from "../membership/guard";

export const WORKSPACE_BILLING_UNAVAILABLE =
  "Company billing isn’t available for this reply. Ask a workspace admin to check billing, or use your own plan or key.";
export const workspaceBillingArgs = { expectedWorkspaceId: v.optional(v.id("workspaces")) };

type BillingSeat = { workspaceId: Id<"workspaces">; name: string; canManage: boolean };
type BillingTarget = BillingSeat & { customerId: string };

export function workspaceBillingEnabled() {
  return process.env.FES_WORKSPACE_BILLING === "on";
}

export function workspaceBillingTarget(workspaceId: Id<"workspaces">) {
  return { workspaceId, customerId: `workspace_${workspaceId}` };
}

export async function billingWorkspaceAtSend(ctx: QueryCtx, userId: string) {
  if (!process.env.AUTUMN_SECRET_KEY || !workspaceBillingEnabled()) return undefined;
  return (await workspaceForActor(ctx, userId))?.workspaceId;
}

export async function holdsBillingSeat(ctx: QueryCtx, userId: string, workspaceId: Id<"workspaces">) {
  return (await activeMembershipFor(ctx, userId))?.workspaceId === workspaceId &&
    (await ctx.db.get(workspaceId)) !== null;
}

async function workspaceForActor(ctx: QueryCtx, userId: string): Promise<BillingSeat | null> {
  if (!workspaceBillingEnabled()) return null;
  const seat = await activeMembershipFor(ctx, userId);
  if (!seat) return null;
  const workspace = await ctx.db.get(seat.workspaceId);
  if (!workspace) return null;
  return {
    workspaceId: workspace._id,
    name: workspace.name,
    canManage: roleAtLeast(seat.role, "admin"),
  };
}

export const current = internalQuery({
  args: { userId: v.string() },
  handler: (ctx, { userId }) => workspaceForActor(ctx, userId),
});

export const view = query({
  args: { expectedSubject: v.string() },
  handler: async (ctx, { expectedSubject }) => {
    const identity = await signedInIdentity(ctx);
    return identity?.subject === expectedSubject ? await workspaceForActor(ctx, identity.subject) : null;
  },
});

export async function activeBillingTarget(ctx: Pick<ActionCtx, "runQuery">, userId: string): Promise<BillingTarget | null> {
  const workspace = await ctx.runQuery(internal.billing.workspace.current, { userId });
  return workspace && { ...workspace, ...workspaceBillingTarget(workspace.workspaceId) };
}

export async function requireBillingTarget(
  ctx: ActionCtx,
  { expectedWorkspaceId, manage }: { expectedWorkspaceId?: Id<"workspaces">; manage?: boolean } = {},
): Promise<BillingTarget> {
  if (!process.env.AUTUMN_SECRET_KEY) throw appError("BILLING_OFF", "Billing is not available right now.");
  const identity = await signedInIdentity(ctx);
  if (!identity) throw appError("SIGNED_OUT", "Sign in to open billing.");
  const target = await activeBillingTarget(ctx, identity.subject);
  if (!target) {
    throw appError("WORKSPACE_BILLING_UNAVAILABLE", "Company billing is not available for your workspace.");
  }
  if (expectedWorkspaceId !== undefined && expectedWorkspaceId !== target.workspaceId) {
    throw appError("BILLING_WORKSPACE_CHANGED", "Your workspace changed. Reopen billing and try again.");
  }
  if (manage && !target.canManage) {
    throw appError("BILLING_MANAGER_REQUIRED", "Only workspace owners and admins can manage billing.");
  }
  if (manage && expectedWorkspaceId === undefined) {
    throw appError("BILLING_WORKSPACE_REQUIRED", "Reopen billing to confirm the workspace before continuing.");
  }
  return target;
}
