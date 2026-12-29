import { defineTable } from "convex/server";
import { v, type Infer } from "convex/values";

import { modelKeyProvider } from "../modelKeys/tables";
import { companyKeyFunding } from "../workspaceModelKeys/tables";

/* The AI plans people connect to their own account. Tokens are encrypted for
   one person and provider (vault.ts), are only read on the server, and are
   never part of what the browser gets (connections.ts). */

export const AI_PLAN_PROVIDERS = ["chatgpt", "grok", "claude"] as const;
export type AiPlanProvider = (typeof AI_PLAN_PROVIDERS)[number];
export const aiPlanProvider = v.union(
  v.literal("chatgpt"),
  v.literal("grok"),
  v.literal("claude"),
);

/** Whose plan it is. Every read and write names both. */
export const ownerFields = { userId: v.string(), provider: aiPlanProvider };
export type PlanOwner = { userId: string; provider: AiPlanProvider };

export const sealedTokensFields = {
  accessTokenCipher: v.string(),
  refreshTokenCipher: v.optional(v.string()),
  expiresAt: v.number(),
};
const sealedTokens = v.object(sealedTokensFields);
export type SealedTokens = Infer<typeof sealedTokens>;

export const signInFailure = v.union(
  v.literal("denied"),
  v.literal("expired"),
  v.literal("unavailable"),
);
export type SignInFailure = Infer<typeof signInFailure>;

/** The two secrets that can be revoked. */
export const revocable = v.union(v.literal("access"), v.literal("refresh"));
export type Revocable = Infer<typeof revocable>;

/** How much of one of the plan's limits is used, as the provider last said. */
export const usageWindow = v.object({
  usedPercent: v.number(),
  resetsAt: v.number(),
  /** How long the limit runs, when the provider says. */
  windowMinutes: v.optional(v.number()),
});
export type UsageWindow = Infer<typeof usageWindow>;

/** Everyone a plan or a key can be from, each at most once per person. */
export const connectionProvider = v.union(
  v.literal("chatgpt"),
  v.literal("grok"),
  v.literal("claude"),
  v.literal("openrouter"),
  v.literal("openai"),
  v.literal("anthropic"),
);
export type ConnectionProvider = Infer<typeof connectionProvider>;

/** What to do when a plan or key runs out (runOut.ts). Until someone says, "ask". */
export const runOutChoice = v.union(v.literal("ask"), v.literal("next"), v.literal("credits"));
export type RunOutChoice = Infer<typeof runOutChoice>;

/** A plan or a key, by whose it is. */
export const connectionRef = v.object({
  kind: v.union(v.literal("plan"), v.literal("key")),
  provider: connectionProvider,
});
export type ConnectionRef = Infer<typeof connectionRef>;

/** Kept on a reply that moved on because its plan or key ran out. */
export const switchedReply = v.object({
  /** Everything that ran out, first to last. */
  ranOut: v.array(connectionRef),
  to: v.union(connectionRef, v.object({ kind: v.literal("credits") })),
  /** What it was sent with, which Try again goes back to. */
  sent: v.object({
    model: v.optional(v.string()),
    ownKey: v.optional(v.union(modelKeyProvider, v.null())),
    companyKey: v.optional(companyKeyFunding),
  }),
  /** The runs it moved off. A Stop pressed on one still counts. */
  replaced: v.array(v.string()),
});
export type SwitchedReply = Infer<typeof switchedReply>;

export const planModel = v.object({
  id: v.string(),
  name: v.string(),
  vision: v.boolean(),
  reasoning: v.boolean(),
});

export const aiPlanTables = {
  /* One row per person and provider. */
  aiPlanConnections: defineTable({
    ...ownerFields,
    /** The plan's or the account's name, as the provider gives it. */
    label: v.optional(v.string()),
    state: v.union(
      v.object({ kind: v.literal("connected"), ...sealedTokensFields }),
      v.object({ kind: v.literal("needs_reconnect") }),
    ),
    /** Who is refreshing the tokens, so that nobody else does (refresh.ts).
     *  `failed` holds everyone back for a moment after a try got no answer. */
    refreshing: v.optional(
      v.object({ lease: v.string(), until: v.number(), failed: v.boolean() }),
    ),
    /** When the plan's limit ends, while it's reached. */
    limitedUntil: v.optional(v.number()),
    /** The models it can use, and when the provider last said so (models.ts). */
    models: v.optional(v.object({ list: v.array(planModel), checkedAt: v.number() })),
    /** Set while the person has turned it off without disconnecting. */
    pausedAt: v.optional(v.number()),
    usage: v.optional(v.array(usageWindow)),
    createdAt: v.number(),
  }).index("by_userId_and_provider", ["userId", "provider"]),

  /* A sign-in in progress, or how the last one failed. One per person and
     provider, cleared once it has expired (sweep.ts). */
  aiPlanSignIns: defineTable({
    ...ownerFields,
    state: v.union(
      v.object({
        kind: v.literal("waiting"),
        deviceCodeCipher: v.string(),
        /** What the person types on the provider's page, and its address. */
        userCode: v.string(),
        verificationUrl: v.string(),
        intervalMs: v.number(),
      }),
      v.object({ kind: v.literal("failed"), reason: signInFailure }),
    ),
    expiresAt: v.number(),
  })
    .index("by_userId_and_provider", ["userId", "provider"])
    .index("by_expiresAt", ["expiresAt"]),

  /* What each person agreed to before connecting, and when (agreements.ts).
     One row per person, provider and version of the notice. */
  aiPlanAgreements: defineTable({
    ...ownerFields,
    wording: v.string(),
    agreedAt: v.number(),
  }).index("by_userId_and_provider_and_wording", ["userId", "provider", "wording"]),

  /* The order someone arranged their plans and keys in (order.ts), and what
     to do when one of them runs out (runOut.ts). */
  aiPlanOrders: defineTable({
    userId: v.string(),
    order: v.array(connectionProvider),
    whenRunOut: v.optional(runOutChoice),
  }).index("by_userId", ["userId"]),

  /* Tokens whose connection is gone, until the provider has revoked them
     (revoke.ts). Nothing else reads this table, so they can't be used. */
  aiPlanRevocations: defineTable({
    ...ownerFields,
    secret: revocable,
    tokenCipher: v.string(),
    attempts: v.number(),
    nextAttemptAt: v.number(),
  }).index("by_nextAttemptAt", ["nextAttemptAt"]),
};
