import type { PlanProvider } from "./providers";
import { standInFor } from "./standIn";
import type { AiPlanProvider, PlanOwner } from "./tables";
import { canStorePlans } from "./vault";

const listed = (setting: string | undefined) => (setting ?? "").split(",").map((entry) => entry.trim());

/** Whether this person can have a plan from this provider. FES_AI_PLANS, a
 *  comma list, names the providers that are on, and empty means none. While
 *  FES_AI_PLANS_TESTERS has anything in it, a comma list of user ids, they are
 *  on for those people only. */
function isPlanOn({ userId, provider }: PlanOwner): boolean {
  if (!listed(process.env.FES_AI_PLANS?.toLowerCase()).includes(provider)) return false;
  const testers = process.env.FES_AI_PLANS_TESTERS;
  return !testers || listed(testers).includes(userId);
}

/** How a provider is reached, or null. Only the stand-in exists so far. */
export const providerFor = (provider: AiPlanProvider): PlanProvider | null =>
  standInFor(provider);

/** Switched on for this person, and everything it needs is here. Asked before
 *  a sign-in and again before every model request. */
export const canConnect = (owner: PlanOwner): boolean =>
  isPlanOn(owner) && canStorePlans() && providerFor(owner.provider) !== null;
