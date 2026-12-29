import { chatgpt } from "./chatgpt";
import { grok } from "./grok";
import type { PlanProvider } from "./providers";
import { standInFor, usesStandIn } from "./standIn";
import { AI_PLAN_PROVIDERS, type AiPlanProvider, type PlanOwner } from "./tables";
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

const PROVIDERS: Partial<Record<AiPlanProvider, PlanProvider>> = { chatgpt, grok };

/** How a provider is reached, or null when there is no way yet. With a stand-in
 *  set, nothing here ever reaches a real one. */
export const providerFor = (provider: AiPlanProvider): PlanProvider | null =>
  usesStandIn() ? standInFor(provider) : (PROVIDERS[provider] ?? null);

/** Switched on for this person, and everything it needs is here. Asked before
 *  a sign-in and again before every model request. */
export const canConnect = (owner: PlanOwner): boolean =>
  isPlanOn(owner) && canStorePlans() && providerFor(owner.provider) !== null;

/** The providers anyone who signs up can connect, for pages seen signed out.
 *  None while there is a testers list. */
export const plansOnForEveryone = (): AiPlanProvider[] =>
  process.env.FES_AI_PLANS_TESTERS
    ? []
    : AI_PLAN_PROVIDERS.filter((provider) => canConnect({ userId: "", provider }));
