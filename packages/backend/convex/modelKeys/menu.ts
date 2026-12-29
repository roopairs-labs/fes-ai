import { query } from "../membership/guard";
import { MAX_MODELS } from "../models";
import { keyAnswers, modelOnSavedKey } from "./answers";
import { MODEL_KEY_PROVIDERS } from "./providers";

/** The catalog models whose replies run on the caller's own saved key, by slug. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<string[]> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const keys = await ctx.db
      .query("userModelKeys")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", identity.subject))
      .take(MODEL_KEY_PROVIDERS.length);
    if (keys.length === 0) return [];
    const saved = new Set(keys.map((key) => key.provider));
    const listed = await ctx.db
      .query("models")
      .withIndex("by_enabled", (q) => q.eq("enabled", true))
      .take(MAX_MODELS);
    return listed
      .filter((entry) => {
        const model = entry.tier === undefined ? modelOnSavedKey(entry.slug) : null;
        return model !== null && saved.has(model.provider) && keyAnswers(entry);
      })
      .map((entry) => entry.slug);
  },
});
