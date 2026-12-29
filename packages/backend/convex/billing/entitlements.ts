import type { ActionCtx } from "../_generated/server";
import { createBillingClient, isPaidCustomer } from "../inference/billing";
import { capabilityGateOn, type Capability } from "../inference/capabilityGates";
import { appError, enforceAccess } from "../membership/guard";
import { activeBillingTarget } from "./workspace";

export async function hasCapabilityAccess(ctx: ActionCtx, userId: string, capability: Capability): Promise<boolean> {
  if (!capabilityGateOn(capability)) return true;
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
