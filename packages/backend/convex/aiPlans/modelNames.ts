import { isPlanProvider } from "./providers";
import type { AiPlanProvider } from "./tables";

/* How a chat names a model on someone's own plan: "chatgpt:gpt-5.5". A tier
   has no ":" and a catalog slug always has a "/", so the three never mix. */

export type PlanModelPick = { provider: AiPlanProvider; modelId: string };

export const planModelName = ({ provider, modelId }: PlanModelPick) => `${provider}:${modelId}`;

export function parsePlanModel(name: string | undefined): PlanModelPick | null {
  const [, provider, modelId] = /^([a-z]+):([\w.-]{1,100})$/.exec(name ?? "") ?? [];
  return provider && modelId && isPlanProvider(provider) ? { provider, modelId } : null;
}
