import type { ActionCtx } from "../_generated/server";
import { createBillingClient, isPaidCustomer } from "../inference/billing";
import { activeBillingTarget } from "./workspace";

export async function hasWorkspacePaidPlan(ctx: ActionCtx, userId: string): Promise<boolean> {
  const autumn = createBillingClient();
  if (!autumn) return true;
  const target = await activeBillingTarget(ctx, userId);
  if (!target || !(await isPaidCustomer({ autumn, customerId: target.customerId }))) return false;
  return (await activeBillingTarget(ctx, userId))?.workspaceId === target.workspaceId;
}
