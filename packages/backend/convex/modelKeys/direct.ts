import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { directModelFor, type DirectModel, type DirectProvider } from "../inference/directModel";
import type { ModelRoute } from "../inference/modelRoute";
import { loadSavedKey, type ModelKeyProblem } from "./resolve";
import { isKeyProviderOn } from "./switches";

/* The rule for what a saved key answers. The model menu reads it too
   (menu.ts), so it marks exactly what a reply would run on that key. */

/** The maker's model a saved key is asked for instead of OpenRouter. Null when
 *  keys don't serve it here. */
export function modelOnSavedKey(slug: string | undefined): DirectModel | null {
  const model = slug ? directModelFor(slug) : null;
  return model && isKeyProviderOn(model.provider) ? model : null;
}

/** A saved key answers a model the catalog still lists, unless it paints. */
export const keyAnswers = (listed: { capabilities: { imageOutput: boolean } } | null) =>
  listed !== null && !listed.capabilities.imageOutput;

export type DirectRoute =
  | { ok: true; route: Extract<ModelRoute, { kind: "key" }> }
  | { ok: false; problem: ModelKeyProblem; provider: DirectProvider };

/** The way to a model someone picked on the OpenAI or Anthropic key they saved.
 *  Null when they have none for that model, and OpenRouter serves it as always.
 *  A saved key that doesn't work is a problem to tell them about: the reply
 *  never moves to another way of paying by itself. Nor does it when a key was
 *  removed or saved after it was sent (`ownKey`, sentOn.ts). */
export async function resolveDirectRoute(
  ctx: ActionCtx,
  { userId, slug, ownKey }: { userId: string; slug: string | undefined; ownKey?: DirectProvider | null },
): Promise<DirectRoute | null> {
  if (ownKey === null) return null;
  const notOnKey: DirectRoute | null = ownKey ? { ok: false, problem: "key_gone", provider: ownKey } : null;
  const model = modelOnSavedKey(slug);
  if (!model) return notOnKey;
  const key = await loadSavedKey(ctx, userId, model.provider);
  if (!key) return notOnKey;
  /* One that has left the catalog runs as Auto, which isn't theirs to pay for. */
  const { custom } = await ctx.runQuery(internal.models.streamModelConfigInternal, {
    modelKey: "Auto",
    wireModel: slug,
  });
  if (!keyAnswers(custom)) return notOnKey;
  if (key.status !== "valid") {
    return { ok: false, problem: `key_${key.status}`, provider: model.provider };
  }
  return { ok: true, route: { kind: "key", model, apiKey: key.apiKey } };
}
