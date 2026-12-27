"use client";

import { useConvexAuth } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import {
  activeFreeTier,
  type ActiveFreeTier,
  freeResetAt,
  resetTimeLabel,
  utcDay,
} from "@/lib/free-tier";
import { useClock } from "@/lib/use-clock";
import { useQueryResult } from "@/lib/use-optional-query";

/** Today's free count for the signed-in user, as the server has it. */
export function useFreeTierStatus() {
  const { isAuthenticated } = useConvexAuth();
  /* Rolls over at 00:00 UTC, so a tab left open overnight picks up the
     fresh count without a reload. */
  const day = useClock(utcDay);
  return useQueryResult(
    api.freeTier.usage.status,
    isAuthenticated ? { day } : "skip",
    "free tier status",
  );
}

/** The signed-in user's free tier, or null when their own key (or a paid
 *  plan) serves them. `isPaid` comes from the caller's useModelAccess. */
export function useFreeTier(isPaid: boolean | null): ActiveFreeTier | null {
  /* A badge, not a gate: the server enforces the limit on send, so a failed
     read just hides the count instead of taking the composer down. */
  const { data: status } = useFreeTierStatus();
  const { billing } = useDeploymentFeatures();
  return activeFreeTier({ status, billing, isPaid });
}

/** When today's count resets, on the reader's own clock: "at 4:00 PM". */
export function useFreeResetLabel(): string {
  return useClock((now) => resetTimeLabel(freeResetAt(now), now));
}
