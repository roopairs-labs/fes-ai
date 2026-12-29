import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { wrapLanguageModel, type LanguageModel, type ModelMessage } from "ai";

import type { Id } from "../_generated/dataModel";
import { buildDirectModel } from "./directModel";
import type { DirectModel, DirectProvider } from "./directNames";
import { MODEL_IDS, type ModelKey } from "./modelTiers";
import { routesPerRequest, stripEncryptedReasoning } from "./reasoningReplay";
import { reportedCostUsd } from "./turnUsage";
import { wholeText } from "./wholeText";

export type PlanProvider = "chatgpt" | "grok" | "claude";

export type ModelRoute =
  | { kind: "openrouter"; apiKey: string; source: "user" | "deployment" }
  | {
      kind: "openrouter";
      apiKey: string;
      source: "workspace";
      /** The workspace and row this reply was chosen to run on. A later seat
       *  move does not change them. */
      workspaceId: Id<"workspaces">;
      keyId: Id<"workspaceModelKeys">;
      keyCipher: string;
    }
  | { kind: "key"; model: DirectModel; apiKey: string }
  | { kind: "plan"; provider: PlanProvider };

type ReplyLanguageModel = Exclude<LanguageModel, string>;
type ProviderOptions = ModelMessage["providerOptions"];

export type PlanModelBuilder = (options: {
  provider: PlanProvider;
  fetch: typeof globalThis.fetch;
}) => ReplyLanguageModel;

export class PlanModelUnavailableError extends Error {
  constructor(readonly provider: PlanProvider) {
    super("This reply's language model is not available.");
    this.name = "PlanModelUnavailableError";
  }
}

export type RepairModelOptions = {
  providerOptions?: (retry?: { failedProvider?: string }) => ProviderOptions;
  servingProvider?: (metadata: unknown) => string | undefined;
  reportedCost?: typeof reportedCostUsd;
};

export type ReplyModel = {
  model: ReplyLanguageModel;
  providerOptions?: ProviderOptions;
  replayMessages?: typeof stripEncryptedReasoning;
  repair: RepairModelOptions;
};

export const openRouterRepair: RepairModelOptions = {
  providerOptions: (retry) => ({
    openrouter: {
      usage: { include: true },
      reasoning: { exclude: true },
      // Try a different upstream, not a different model: it may reject the files already in the prompt.
      ...(retry
        ? {
            provider: retry.failedProvider
              ? { ignore: [retry.failedProvider] }
              : { sort: "throughput" },
          }
        : {}),
    },
  }),
  servingProvider(metadata) {
    const provider = (metadata as { openrouter?: { provider?: unknown } } | undefined)
      ?.openrouter?.provider;
    return typeof provider === "string" && provider.length > 0 ? provider : undefined;
  },
  reportedCost: reportedCostUsd,
};

export function buildReplyModel({
  route,
  modelKey,
  modelOverride,
  thinking,
  fetch,
  buildPlanModel,
}: {
  route: ModelRoute;
  modelKey: ModelKey;
  modelOverride: { slug: string; capabilities: { reasoning: boolean } } | null;
  thinking: boolean;
  fetch: typeof globalThis.fetch;
  buildPlanModel?: PlanModelBuilder;
}): ReplyModel {
  if (route.kind === "plan") {
    if (!buildPlanModel) throw new PlanModelUnavailableError(route.provider);
    return {
      model: withWholeText(buildPlanModel({ provider: route.provider, fetch })),
      repair: {},
    };
  }
  if (route.kind === "key") {
    const direct = buildDirectModel({
      model: route.model,
      apiKey: route.apiKey,
      reasoning: modelOverride?.capabilities.reasoning ?? false,
      thinking,
      fetch,
    });
    return { ...direct, model: withWholeText(direct.model) };
  }

  const model = createOpenRouterChatModel({
    apiKey: route.apiKey,
    modelKey,
    overrideSlug: modelOverride?.slug,
    fetch,
  });
  return {
    model,
    providerOptions: {
      openrouter: {
        usage: { include: true },
        // Models without reasoning support reject the parameter; leave it out even when thinking is on.
        ...(thinking && (modelOverride?.capabilities.reasoning ?? true)
          ? { reasoning: { enabled: true, effort: "medium" } }
          : reasoningOffOptionsFor(modelKey, modelOverride)),
      },
    },
    // Auto can change models between steps; the next model cannot read the previous one's encrypted reasoning.
    ...(routesPerRequest(model.modelId) ? { replayMessages: stripEncryptedReasoning } : {}),
    repair: openRouterRepair,
  };
}

export function replyModelAnalytics(planProvider?: PlanProvider, keyProvider?: DirectProvider) {
  if (planProvider) {
    return { identity: { provider: planProvider }, properties: { source: "plan" as const } };
  }
  return keyProvider
    ? { identity: { provider: keyProvider }, properties: { source: "key" as const } }
    : { identity: { provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1" }, properties: {} };
}

// Per-model `reasoning` provider options for when the user's thinking toggle
// is OFF, verified against OpenRouter (July 2026):
// - Fast (gpt-5.4-nano) supports turning reasoning fully off, so we do exactly
//   that — `enabled: false` means OFF means OFF, no hidden thinking tokens.
// - Basic (Kimi K2.6) is a hybrid thinker: `enabled: false` selects its
//   non-thinking mode. Never send an effort here — any effort value would
//   ENABLE thinking.
// - Auto can route to reasoning-by-default models, so exclude any reasoning
//   from the output. Don't set an effort here: that would ENABLE thinking on
//   reasoning-capable routes.
// - Max/Heavy (Grok 4.5) always reasons and can't be turned off, so the best
//   "off" is hiding the reasoning from the output entirely.
export const REASONING_OFF_OPTIONS: Record<
  ModelKey,
  { reasoning: { enabled?: false; effort?: "low"; exclude?: true } } | undefined
> = {
  Auto: { reasoning: { exclude: true } },
  Fast: { reasoning: { enabled: false } },
  Basic: { reasoning: { enabled: false } },
  Max: { reasoning: { exclude: true } },
  // Image never goes through the chat-completions reasoning path.
  Image: undefined,
};

// The reasoning-off table above is verified against the DEFAULT tier models,
// so it can't speak for an admin override (console Models tab). For an
// overridden tier: a reasoning-capable model gets `exclude` (hide it — the
// universally safe "off"), and a model without the reasoning parameter gets
// nothing at all, since any reasoning config risks a hard reject.
export function reasoningOffOptionsFor(
  modelKey: ModelKey,
  override: { capabilities: { reasoning: boolean } } | null,
): { reasoning: { enabled?: false; effort?: "low"; exclude?: true } } | object {
  if (!override) return REASONING_OFF_OPTIONS[modelKey] ?? {};
  return override.capabilities.reasoning ? { reasoning: { exclude: true } } : {};
}

export function createOpenRouterChatModel({
  apiKey,
  modelKey,
  overrideSlug,
  fetch,
}: {
  apiKey: string;
  modelKey: ModelKey;
  /** Request hook, e.g. the access gate's gatedFetch (membership/accessGate). */
  fetch?: typeof globalThis.fetch;
  // Admin tier override (convex/models.ts) — routes the tier to this slug
  // instead of its MODEL_IDS default.
  overrideSlug?: string;
}) {
  const openRouter = createOpenRouter({ apiKey, ...(fetch ? { fetch } : {}) });
  const modelId = overrideSlug ?? MODEL_IDS[modelKey];

  // Leave provider routing to OpenRouter so account privacy settings and
  // current provider availability can both be honored.
  const model = openRouter.chat(modelId, {
    // A single model step can otherwise fan out into dozens of integration
    // calls before the SDK's step cap can intervene.
    parallelToolCalls: false,
  });

  // The provider's stock image allowlist is anchored on file extensions —
  // Convex storage URLs have none, so the SDK "helpfully" downloads each
  // image and base64-inlines it INSIDE the stream's 64MB isolate, which
  // OOMs on multi-MB uploads ("JavaScript execution ran out of memory").
  // OpenRouter fetches plain https URLs provider-side just fine; accept
  // them all so image parts ride through as URLs, never as bytes here.
  // (Typed read-only, but it's a plain instance field set in the
  // provider's constructor — this override is the whole point.)
  (model as { supportedUrls: Record<string, RegExp[]> }).supportedUrls = {
    ...model.supportedUrls,
    "image/*": [/^data:image\/[a-zA-Z]+;base64,/, /^https?:\/\//],
  };
  return withWholeText(model);
}

function withWholeText(model: ReplyLanguageModel) {
  // Cutting long text can leave half an emoji, which providers may reject.
  return wrapLanguageModel({
    model,
    middleware: { transformParams: async ({ params }) => wholeText(params) },
  });
}
