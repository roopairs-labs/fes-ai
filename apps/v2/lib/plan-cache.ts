"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";

import {
  PAID_PLAN_IDS,
  readUsageSummary,
  type CustomerLike,
  type PlanId,
} from "@/lib/plan";

/* Autumn answers noticeably later than Clerk, so the plan badge used to pop
   in after the rest of the user row. Cache the last known plan per user in
   localStorage: repeat visits paint it immediately and the live answer
   replaces it silently (it almost always matches). */

export type PlanSummary = { planId: PlanId | null; planName: string };

const cacheKey = (userId: string) => `plan-summary:${userId}`;

const neverChanges = () => () => {};

function readStored(userId: string): string | null {
  try {
    return localStorage.getItem(cacheKey(userId));
  } catch {
    return null; // private mode etc.
  }
}

function parsePlan(raw: string | null): PlanSummary | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PlanSummary>;
    const planId =
      parsed.planId != null &&
      (PAID_PLAN_IDS as readonly string[]).includes(parsed.planId)
        ? (parsed.planId as PlanId)
        : null;
    if (typeof parsed.planName !== "string") return null;
    return { planId, planName: parsed.planName };
  } catch {
    return null;
  }
}

/**
 * Last known plan for `userId`, or null while it's still unknown (first
 * visit, Autumn pending). Resolution order: live Autumn answer, then the
 * cache, then "Free" once Autumn has genuinely finished without a
 * customer. `customerUnsettled` must cover errors as well as loading —
 * a failed fetch (the pre-auth window on reload) means UNKNOWN, not
 * "Free": claiming Free here once tricked the model picker into
 * downgrading a paid user's stored pick on every reload.
 */
export function useCachedPlan(
  userId: string | undefined,
  customer: CustomerLike,
  customerUnsettled: boolean,
): PlanSummary | null {
  /* SSR and hydration never touch storage, and a remembered plan is there in
     the first paint after them. The raw string, so React compares by value. */
  const stored = useSyncExternalStore(
    neverChanges,
    () => (userId ? readStored(userId) : null),
    () => null,
  );
  const cached = useMemo(() => parsePlan(stored), [stored]);

  useEffect(() => {
    if (!userId || !customer) return;
    const { planId, planName } = readUsageSummary(customer);
    try {
      localStorage.setItem(
        cacheKey(userId),
        JSON.stringify({ planId, planName } satisfies PlanSummary),
      );
    } catch {
      // private mode etc. — next visit just loads the slow way
    }
  }, [userId, customer]);

  if (customer) {
    const { planId, planName } = readUsageSummary(customer);
    return { planId, planName };
  }
  if (cached) return cached;
  if (!customerUnsettled) return { planId: null, planName: "Free" };
  return null;
}
