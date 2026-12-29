"use client";

import type { CustomerLike, PlanId } from "@/lib/plan";
import { useCachedUsage } from "@/lib/usage-cache";

export type PlanSummary = { planId: PlanId | null; planName: string };

export function useCachedPlan(
  buyer: string | null,
  customer: CustomerLike,
  customerUnsettled: boolean,
): PlanSummary | null {
  const usage = useCachedUsage(buyer, customer, customerUnsettled);
  return usage && { planId: usage.planId, planName: usage.planName };
}
