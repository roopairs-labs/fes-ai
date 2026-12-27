"use client";

import { useConvexAuth } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { activeFreeTier, type ActiveFreeTier, utcDay } from "@/lib/free-tier";
import { useClock } from "@/lib/use-clock";
import { useOptionalQuery } from "@/lib/use-optional-query";

/** The signed-in user's free tier, or null when their own key (or a paid
 *  plan) serves them. `isPaid` comes from the caller's useModelAccess. */
export function useFreeTier(isPaid: boolean | null): ActiveFreeTier | null {
  const { isAuthenticated } = useConvexAuth();
  /* Rolls over at 00:00 UTC, so a tab left open overnight picks up the
     fresh count without a reload. */
  const day = useClock(utcDay);
  /* A badge, not a gate: the server enforces the limit on send, so a failed
     read just hides the count instead of taking the composer down. */
  const status = useOptionalQuery(
    api.freeTier.usage.status,
    isAuthenticated ? { day } : "skip",
    "free tier status",
  );
  const { billing } = useDeploymentFeatures();
  return activeFreeTier({ status, billing, isPaid });
}
