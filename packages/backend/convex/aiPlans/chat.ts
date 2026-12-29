import { RetryError } from "ai";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { ModelRoute, PlanModelBuilder } from "../inference/modelRoute";
import { readProviderRefusal } from "../inference/turnErrors";
import { chatgptModel } from "./chatgptModel";
import { grokModel } from "./grokModel";
import { parsePlanModel } from "./modelNames";
import { PlanError, type PlanProblem } from "./problems";
import { planFetch } from "./request";
import { usesStandIn } from "./standIn";
import { providerFor } from "./switches";
import type { AiPlanProvider } from "./tables";

/* A reply on the plan of the person who asked for it. */

type ChatModel = typeof chatgptModel;

const CHAT_MODELS: Partial<Record<AiPlanProvider, ChatModel>> = {
  chatgpt: chatgptModel,
  grok: grokModel,
};

/** The made-up provider talks the way ChatGPT does. */
function chatModelFor(provider: AiPlanProvider): ChatModel | undefined {
  if (!usesStandIn()) return CHAT_MODELS[provider];
  const address = providerFor(provider)?.apiOrigin;
  return address
    ? (options) => chatgptModel({ ...options, baseURL: `${address}/${provider}` })
    : undefined;
}

/** What a provider calls a problem it reports in the answer's stream. */
const STREAMED_PROBLEMS: Record<string, PlanProblem> = {
  usage_limit_reached: "limit_reached",
  usage_not_included: "not_included",
  "subscription:free-usage-exhausted": "limit_reached",
  "personal-team-blocked:spending-limit": "limit_reached",
};

/** Whether a reply failed because of the plan. Null when something else did. */
export function planProblemOf(error: unknown): PlanProblem | null {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  if (last instanceof PlanError) return last.problem;
  const code = readProviderRefusal(last)?.codes.find((name) => Object.hasOwn(STREAMED_PROBLEMS, name));
  return code ? STREAMED_PROBLEMS[code]! : null;
}

/** Whether a connected plan from this provider can answer a chat. */
export const canAnswerChats = (provider: AiPlanProvider) => chatModelFor(provider) !== undefined;

const LIST_LASTS_MS = 60 * 60_000;

export type PlanTurn =
  | { ok: true; route: Extract<ModelRoute, { kind: "plan" }>; buildPlanModel: PlanModelBuilder }
  | { ok: false; provider: AiPlanProvider; problem: PlanProblem };

/** Null when the model isn't one on a plan. When the plan can't be used, that's
 *  a problem to tell the person about: nothing else answers in its place. */
export async function resolvePlanTurn(
  ctx: ActionCtx,
  { userId, model, thinking }: { userId: string; model: string | undefined; thinking: boolean },
): Promise<PlanTurn | null> {
  const pick = parsePlanModel(model);
  if (!pick) return null;
  const { provider, modelId } = pick;
  const owner = { userId, provider };
  const chatModel = chatModelFor(provider);
  if (!chatModel) return { ok: false, provider, problem: "off" };

  const plan = await ctx.runQuery(internal.aiPlans.connections.models, owner);
  if ("problem" in plan) return { ok: false, provider, problem: plan.problem };
  const { id, list, checkedAt } = plan;
  if (Date.now() - checkedAt > LIST_LASTS_MS) {
    await ctx.scheduler.runAfter(0, internal.aiPlans.models.refresh, owner);
  }
  const known = list.find(({ id }) => id === modelId);
  if (!known && list.length > 0) return { ok: false, provider, problem: "not_included" };

  return {
    ok: true,
    route: { kind: "plan", provider },
    buildPlanModel: ({ fetch }) =>
      chatModel({
        modelId,
        reasoning: known?.reasoning ?? false,
        thinking,
        fetch: planFetch(ctx, owner, fetch, id),
      }),
  };
}
