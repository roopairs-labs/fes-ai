/* What a plan keeps from this person, to draw locks and upgrade prompts. The
   deployment says which capabilities are for paid plans (convex/features.ts),
   and the server checks every one again. */

import type { CapabilityGates } from "@whirl/backend/convex/inference/capabilityGates";

import { isCustomModelKey } from "@/lib/models";

/** True where this person's plan doesn't include the capability. */
export type PlanLocks = CapabilityGates;

export const NO_PLAN_LOCKS: PlanLocks = {
  thinking: false,
  search: false,
  images: false,
  largeModels: false,
  largeUploads: false,
  compaction: false,
  connectedApps: false,
  customServers: false,
  skills: false,
  artifacts: false,
  memory: false,
  lockedChats: false,
};

/** Only someone known to have no plan is locked out of anything. An unknown
 *  plan, or a deployment that hasn't said what's paid, shows no locks. */
export function planLocks(
  gates: CapabilityGates | undefined,
  isPaid: boolean | null | undefined,
): PlanLocks {
  return isPaid === false && gates ? gates : NO_PLAN_LOCKS;
}

/** Whether the plan keeps this model from them. `restricted` is the console's
 *  list of paid tiers; catalog models count as on it. */
export function isModelLocked(
  key: string,
  {
    locks,
    restricted,
    paints,
  }: { locks: PlanLocks; restricted: ReadonlySet<string>; paints: boolean },
): boolean {
  return paints
    ? locks.images
    : locks.largeModels && (isCustomModelKey(key) || restricted.has(key));
}
