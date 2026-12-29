import { createAnthropic, type AnthropicLanguageModelOptions } from "@ai-sdk/anthropic";
import { createOpenAI, type OpenAILanguageModelResponsesOptions } from "@ai-sdk/openai";
import { defaultSettingsMiddleware, wrapLanguageModel } from "ai";

import { plainRefusals } from "../modelKeys/plainRefusals";
import type { DirectModel } from "./directNames";
import type { ReplyModel } from "./modelRoute";

/* A chat model asked at its maker, on a person's own OpenAI or Anthropic key,
   instead of through OpenRouter. */

/* Claude models up to 4.5 think within a token budget. Later ones decide for
   themselves how long to think. */
const BUDGETED_THINKING = /-4-[0-5]$/;
const THINKING_BUDGET_TOKENS = 8_000;

/* Anthropic wants a limit on every request. For a model newer than the package
   its own default is 4,096, which would cut a long reply short. The thinking
   budget is added to this, and the two fit the 64,000 most models allow. */
const ANTHROPIC_MAX_OUTPUT_TOKENS = 56_000;

export function buildDirectModel({
  model: { provider, modelId },
  apiKey,
  reasoning,
  thinking,
  fetch,
}: {
  model: DirectModel;
  apiKey: string;
  /** Whether the catalog says this model can think. */
  reasoning: boolean;
  thinking: boolean;
  fetch: typeof globalThis.fetch;
}): Omit<ReplyModel, "replayMessages"> {
  if (provider === "openai") {
    const options = {
      store: false,
      parallelToolCalls: false,
      forceReasoning: reasoning,
      // Some accounts may not ask for summaries, and the whole reply would fail.
      reasoningSummary: null,
    } satisfies OpenAILanguageModelResponsesOptions;
    return {
      model: wrapLanguageModel({
        model: createOpenAI({ apiKey, fetch }).responses(modelId),
        middleware: plainRefusals("openai"),
      }),
      providerOptions: {
        openai: { ...options, ...(reasoning && thinking ? { reasoningEffort: "medium" } : {}) },
      },
      repair: {
        // A repair has little room, so most of it should go to the answer.
        providerOptions: () => ({
          openai: { ...options, ...(reasoning ? { reasoningEffort: "low" } : {}) },
        }),
      },
    };
  }

  const options = { disableParallelToolUse: true } satisfies AnthropicLanguageModelOptions;
  return {
    model: wrapLanguageModel({
      model: createAnthropic({ apiKey, fetch })(modelId),
      middleware: [
        defaultSettingsMiddleware({
          settings: { maxOutputTokens: ANTHROPIC_MAX_OUTPUT_TOKENS },
        }),
        plainRefusals("anthropic"),
      ],
    }),
    providerOptions: {
      anthropic: { ...options, ...(reasoning && thinking ? anthropicThinking(modelId) : {}) },
    },
    repair: { providerOptions: () => ({ anthropic: options }) },
  };
}

function anthropicThinking(modelId: string) {
  return (
    BUDGETED_THINKING.test(modelId)
      ? { thinking: { type: "enabled", budgetTokens: THINKING_BUDGET_TOKENS } }
      : { thinking: { type: "adaptive", display: "summarized" }, effort: "medium" }
  ) satisfies AnthropicLanguageModelOptions;
}
