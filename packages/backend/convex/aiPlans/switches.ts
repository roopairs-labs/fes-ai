import type { PlanProvider } from "./providers";
import { standInFor } from "./standIn";
import type { AiPlanProvider } from "./tables";
import { canStorePlans } from "./vault";

/** Whether FES_AI_PLANS, a comma list, names this provider. Empty means none.
 *  Asked before a sign-in and again before every model request. */
export function isPlanOn(provider: AiPlanProvider): boolean {
  return (process.env.FES_AI_PLANS ?? "")
    .split(",")
    .some((name) => name.trim().toLowerCase() === provider);
}

/** How a provider is reached, or null. Only the stand-in exists so far. */
export const providerFor = (provider: AiPlanProvider): PlanProvider | null =>
  standInFor(provider);

/** Switched on, and everything it needs is here. */
export const canConnect = (provider: AiPlanProvider): boolean =>
  isPlanOn(provider) && canStorePlans() && providerFor(provider) !== null;
