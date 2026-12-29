"use client";

import { useEffect, useMemo } from "react";

import {
  PAID_PLAN_IDS,
  readUsageSummary,
  type CustomerLike,
  type PlanId,
  type UsageSummary,
} from "@/lib/plan";
import { useStoredString } from "@/lib/use-stored-string";

const CACHE_KEY = "billing-usage-summary";

export function readCachedUsage(raw: string | null, buyer: string | null): UsageSummary | null {
  if (!raw || !buyer) return null;
  try {
    const { scope, usage } = JSON.parse(raw) as { scope?: unknown; usage?: Partial<UsageSummary> };
    if (scope !== buyer || !usage) return null;
    const parsed = usage;
    if (typeof parsed.planName !== "string") return null;
    if (typeof parsed.unlimited !== "boolean") return null;
    if (typeof parsed.remainingPct !== "number") return null;
    const planId =
      parsed.planId != null &&
      (PAID_PLAN_IDS as readonly string[]).includes(parsed.planId)
        ? (parsed.planId as PlanId)
        : null;
    const free = parsed.freeMessages;
    const freeMessages =
      free &&
      typeof free.remaining === "number" &&
      typeof free.included === "number" &&
      typeof free.used === "number"
        ? { remaining: free.remaining, included: free.included, used: free.used }
        : null;
    return {
      planId,
      planName: parsed.planName,
      unlimited: parsed.unlimited,
      remainingPct: parsed.remainingPct,
      freeMessages,
      nextResetAt:
        typeof parsed.nextResetAt === "number" ? parsed.nextResetAt : null,
    };
  } catch {
    return null;
  }
}

/**
 * Last known usage for the verified buyer. One slot is replaced on each
 * successful read, so changing workspace does not retain a growing history.
 * A failed fetch means unknown, not "Free".
 */
export function useCachedUsage(
  buyer: string | null,
  customer: CustomerLike,
  customerUnsettled: boolean,
): UsageSummary | null {
  const stored = useStoredString(buyer ? CACHE_KEY : null);
  const cached = useMemo(() => readCachedUsage(stored, buyer), [stored, buyer]);
  const live = useMemo(() => customer && readUsageSummary(customer), [customer]);

  useEffect(() => {
    if (!buyer || !live) return;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ scope: buyer, usage: live }));
    } catch {
      // private mode etc. — next open just loads the slow way
    }
  }, [buyer, live]);

  if (!buyer) return null;
  if (live) return live;
  if (cached) return cached;
  if (!customerUnsettled) return readUsageSummary(null);
  return null;
}
