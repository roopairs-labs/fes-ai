import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { directModelFor, type DirectProvider } from "../inference/directModel";
import type { ModelRoute } from "../inference/modelRoute";
import { loadSavedKey, type ModelKeyProblem } from "./resolve";
import { isKeyProviderOn } from "./switches";

export type DirectRoute =
  | { ok: true; route: Extract<ModelRoute, { kind: "key" }> }
  | { ok: false; problem: ModelKeyProblem; provider: DirectProvider };

/** The way to a model someone picked on the OpenAI or Anthropic key they saved.
 *  Null when they have none for that model, and OpenRouter serves it as always.
 *  A saved key that doesn't work is a problem to tell them about: the reply
 *  never moves to another way of paying by itself. */
export async function resolveDirectRoute(
  ctx: ActionCtx,
  { userId, slug }: { userId: string; slug: string | undefined },
): Promise<DirectRoute | null> {
  const model = slug ? directModelFor(slug) : null;
  if (!model || !isKeyProviderOn(model.provider)) return null;
  const key = await loadSavedKey(ctx, userId, model.provider);
  if (!key) return null;
  /* One that has left the catalog runs as Auto, which isn't theirs to pay for. */
  const { custom } = await ctx.runQuery(internal.models.streamModelConfigInternal, {
    modelKey: "Auto",
    wireModel: slug,
  });
  if (!custom || custom.capabilities.imageOutput) return null;
  if (key.status !== "valid") {
    return { ok: false, problem: `key_${key.status}`, provider: model.provider };
  }
  return { ok: true, route: { kind: "key", model, apiKey: key.apiKey } };
}
