import { defineTable } from "convex/server";
import { v, type Infer } from "convex/values";

/* Who a user's own model key talks to. OpenAI and Anthropic keys can be saved
   and used where they're switched on (switches.ts), for the models that
   provider makes (direct.ts). Everything else runs on OpenRouter's. */
export const modelKeyProvider = v.union(
  v.literal("openrouter"),
  v.literal("openai"),
  v.literal("anthropic"),
);
export type ModelKeyProvider = Infer<typeof modelKeyProvider>;

/** The providers whose keys answer their own models (direct.ts). */
export const directKeyProvider = v.union(v.literal("openai"), v.literal("anthropic"));

/* unverified: saved, but the provider couldn't be reached to check it.
   valid: the provider accepted it at verifiedAt.
   invalid: the provider turned it down. verifiedAt is when it was last
   asked, whether or not it answered. */
export const modelKeyStatus = v.union(
  v.literal("unverified"),
  v.literal("valid"),
  v.literal("invalid"),
);
export type ModelKeyStatus = Infer<typeof modelKeyStatus>;

export const modelKeyTables = {
  /* One row per (user, provider). keyCipher is the API key encrypted with
     the `modelKeys` keyring (inference/crypto.ts). It is read only by the
     internal key resolver and never leaves the server: client-facing
     queries return last4 and status. */
  userModelKeys: defineTable({
    userId: v.string(),
    provider: modelKeyProvider,
    keyCipher: v.string(),
    last4: v.string(),
    status: modelKeyStatus,
    verifiedAt: v.optional(v.number()),
    /** Set while the person has turned it off without removing it. */
    pausedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_userId_and_provider", ["userId", "provider"]),
  /* How many times each person has removed an OpenAI or Anthropic key, or lost
     their saved keys with their seat (end.ts). A save that was still being
     checked then sees the number change, and doesn't put a key back
     (manage.ts). One row for each (user, provider), used again. */
  modelKeyRemovals: defineTable({
    userId: v.string(),
    provider: modelKeyProvider,
    count: v.number(),
  }).index("by_userId_and_provider", ["userId", "provider"]),
  /* How often each person has had a key checked in their current minute
     (quota.ts). One row a person, used again. */
  modelKeyQuota: defineTable({
    userId: v.string(),
    start: v.number(),
    count: v.number(),
  }).index("by_userId", ["userId"]),
};
