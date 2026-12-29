import type { QueryCtx } from "../_generated/server";
import { hasControls, holdOn, workspaceAllows, type Hold } from "../aiPlans/controls";
import type { DirectProvider } from "../inference/directNames";
import { query } from "../membership/guard";
import { MAX_MODELS } from "../models";
import { companyKeyChoiceForSend } from "../workspaceModelKeys/funding";
import { keyAnswers, modelOnSavedKey } from "./answers";
import { MODEL_KEY_PROVIDERS } from "./providers";

type HeldModel = { slug: string; provider: DirectProvider; reason: Hold };

/** Which catalog models the caller's saved keys answer, and which of those are
 *  turned off for now. */
async function keyedModels(ctx: QueryCtx, userId: string) {
  const none = { usable: [] as string[], held: [] as HeldModel[] };
  const keys = await ctx.db
    .query("userModelKeys")
    .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId))
    .take(MODEL_KEY_PROVIDERS.length);
  if (keys.length === 0) return none;
  const saved = new Map(
    await Promise.all(keys.map(async (key) => [key.provider, await holdOn(ctx, userId, key)] as const)),
  );
  const listed = await ctx.db
    .query("models")
    .withIndex("by_enabled", (q) => q.eq("enabled", true))
    .take(MAX_MODELS);
  for (const entry of listed) {
    const model = entry.tier === undefined ? modelOnSavedKey(entry.slug) : null;
    if (!model || !keyAnswers(entry)) continue;
    const reason = saved.get(model.provider);
    if (reason === null) none.usable.push(entry.slug);
    else if (reason) none.held.push({ slug: entry.slug, provider: model.provider, reason });
  }
  return none;
}

/** The catalog models whose replies run on the caller's own saved key, by slug. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<string[]> => {
    const identity = await ctx.auth.getUserIdentity();
    return identity ? (await keyedModels(ctx, identity.subject)).usable : [];
  },
});

export type KeyState = {
  /** Whether plans or keys of their own are anything this person has. While
   *  they aren't, the model menu says nothing about who pays. */
  controls: boolean;
  workspaceOff: boolean;
  /** Every model FES AI serves through OpenRouter runs on their own key. */
  onOpenRouterKey: boolean;
  /** Those models run on the deployment's key instead. Neither is true on the
   *  workspace's key, or while a saved key hasn't been checked, when it could
   *  turn out either way. */
  sharedKey: boolean;
  /** Catalog models that leave the menu while their key is turned off. */
  held: HeldModel[];
};

/** What the model menu needs to know about the caller's keys. */
export const state = query({
  args: {},
  handler: async (ctx): Promise<KeyState> => {
    const identity = await ctx.auth.getUserIdentity();
    const userId = identity?.subject;
    if (!userId || !hasControls(userId)) {
      return { controls: false, workspaceOff: false, onOpenRouterKey: false, sharedKey: false, held: [] };
    }
    const openRouter = await ctx.db
      .query("userModelKeys")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId).eq("provider", "openrouter"))
      .unique();
    const theirs = openRouter && !(await holdOn(ctx, userId, openRouter)) ? openRouter.status : null;
    const isOnShared = theirs === null || theirs === "invalid";
    const onCompanyKey = isOnShared && Boolean(await companyKeyChoiceForSend(ctx, userId));
    return {
      controls: true,
      workspaceOff: !(await workspaceAllows(ctx, userId)),
      onOpenRouterKey: theirs === "valid",
      sharedKey: isOnShared && !onCompanyKey && Boolean(process.env.OPENROUTER_API_KEY),
      held: (await keyedModels(ctx, userId)).held,
    };
  },
});
