"use client";

import { useEffect, useState } from "react";
import { useConvexAuth, useQuery } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { activeFreeTier, type ActiveFreeTier, utcDay } from "@/lib/free-tier";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/* The current UTC day, rolling over at 00:00 UTC so a tab left open
   overnight picks up the fresh count without a reload. */
function useUtcDay(): string {
  const [day, setDay] = useState(() => utcDay());
  useEffect(() => {
    const now = Date.now();
    const untilNextDay = MS_PER_DAY - (now % MS_PER_DAY) + 1_000;
    const timer = setTimeout(() => setDay(utcDay()), untilNextDay);
    return () => clearTimeout(timer);
  }, [day]);
  return day;
}

/** The signed-in user's free tier, or null when their own key (or a paid
 *  plan) serves them. `isPaid` comes from the caller's useModelAccess. */
export function useFreeTier(isPaid: boolean | null): ActiveFreeTier | null {
  const { isAuthenticated } = useConvexAuth();
  const day = useUtcDay();
  const status = useQuery(
    api.freeTier.usage.status,
    isAuthenticated ? { day } : "skip",
  );
  const { billing } = useDeploymentFeatures();
  return activeFreeTier({ status, billing, isPaid });
}
