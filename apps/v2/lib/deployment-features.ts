"use client";

import { useQueries } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import type { CapabilityGates } from "@whirl/backend/convex/inference/capabilityGates";

/* The optional services this deployment has switched on (convex/features.ts).
   A self-hosted Whirl can run without billing, web search or long-term
   memory, and the controls for each hide instead of failing.

   Until the live answer lands, assume everything is on: the hosted app then
   never flashes a control away from someone who has it, and a self-hosted
   one tucks its extras away a beat after load. Every caller shares one
   Convex subscription. */

export type DeploymentFeatures = {
  billing: boolean;
  search: boolean;
  memory: boolean;
  /** Whether workspace invites go out by email. */
  inviteEmail: boolean;
  /** Free messages per person per day on the shared model key, or null when
   *  there are none. Undefined until it's known. */
  freeMessagesPerDay?: number | null;
  /** The AI plan providers that are on for everyone. Undefined until it's
   *  known, and then nothing may be said about plans. */
  aiPlans?: AiPlanProvider[];
  /** Which capabilities are for paid plans. Undefined until it's known. */
  planGates?: CapabilityGates;
};

const ASSUME_ALL_ON: DeploymentFeatures = {
  billing: true,
  search: true,
  memory: true,
  // The one that waits for its answer: never promise an email nobody gets.
  inviteEmail: false,
};

/* useQueries, not useQuery: it hands a failed query back as an Error instead
   of throwing it into the tree. This hook sits under the composer and the
   user menu, so a web build that ships a minute before its backend (which
   doesn't have features.get yet) must fall back to "everything on", never
   take the whole app down. */
const FEATURES_QUERY = { features: { query: api.features.get, args: {} } };

export function useDeploymentFeatures(): DeploymentFeatures {
  const { features } = useQueries(FEATURES_QUERY);
  return features === undefined || features instanceof Error
    ? ASSUME_ALL_ON
    : (features as DeploymentFeatures);
}

export type BillingState = "on" | "off" | "unknown";

/** Whether this deployment sells plans, for screens that would otherwise
 *  show one nobody can buy while "assume it's on" holds. A failed read is
 *  "off": lib/billing.ts never asks the billing service then either. */
export function useBillingState(): BillingState {
  const { features } = useQueries(FEATURES_QUERY);
  if (features === undefined) return "unknown";
  if (features instanceof Error) return "off";
  return (features as DeploymentFeatures).billing ? "on" : "off";
}
