import type { QueryCtx } from "../_generated/server";
import { hasControls, holdOn } from "../aiPlans/controls";
import { parsePlanModel } from "../aiPlans/modelNames";
import { readCustomModel } from "../models";
import { keyAnswers, modelOnSavedKey } from "./answers";
import { findKey } from "./manage";
import type { ModelKeyProvider } from "./tables";

/** Whose saved key would answer a message sent now. Null when an OpenAI or
 *  Anthropic key could but none is saved or it's turned off, and undefined when
 *  no key of theirs comes into it. It's kept with the message and its reply, so
 *  that one that waits or is tried again is paid for the way it was sent,
 *  whichever key is saved, paused or removed meanwhile (direct.ts). */
export async function ownKeyFor(
  ctx: QueryCtx,
  userId: string,
  slug: string | undefined,
): Promise<ModelKeyProvider | null | undefined> {
  if (parsePlanModel(slug)) return undefined;
  const model = modelOnSavedKey(slug);
  if (model) {
    const key = await findKey(ctx, userId, model.provider);
    const isUsable = key !== null && (await holdOn(ctx, userId, key)) === null;
    if (isUsable && keyAnswers(await readCustomModel(ctx.db, slug))) return model.provider;
  }
  if (await runsOnOpenRouterKey(ctx, userId)) return "openrouter";
  return model ? null : undefined;
}

/** Only asked where a key can be paused. One that hasn't been checked could turn
 *  out either way, so a reply takes the usual route and finds out. */
async function runsOnOpenRouterKey(ctx: QueryCtx, userId: string): Promise<boolean> {
  if (!hasControls(userId)) return false;
  const key = await findKey(ctx, userId, "openrouter");
  return key?.status === "valid" && (await holdOn(ctx, userId, key)) === null;
}
