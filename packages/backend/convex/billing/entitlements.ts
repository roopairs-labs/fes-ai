import type { ActionCtx } from "../_generated/server";
import { createBillingClient, isPaidCustomer } from "../inference/billing";
import { appError, enforceAccess } from "../membership/guard";
import { activeBillingTarget } from "./workspace";

export async function hasWorkspacePaidPlan(ctx: ActionCtx, userId: string): Promise<boolean> {
  const autumn = createBillingClient();
  if (!autumn) return true;
  const target = await activeBillingTarget(ctx, userId);
  if (!target) return false;
  const paid = await isPaidCustomer({ autumn, customerId: target.customerId });
  if ((await activeBillingTarget(ctx, userId))?.workspaceId !== target.workspaceId) {
    await enforceAccess(ctx);
    throw appError("BILLING_WORKSPACE_CHANGED", "Your workspace changed. Try again with your current workspace.");
  }
  return paid;
}
