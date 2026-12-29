import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { ModelRoute } from "../inference/modelRoute";
import { keyAnswers, modelOnSavedKey } from "./answers";
import { loadSavedKey, type ModelKeyProblem } from "./resolve";
import type { ModelKeyProvider } from "./tables";

type OwnOpenRouterRoute = { kind: "openrouter"; apiKey: string; source: "user" };

export type DirectRoute =
  | { ok: true; route: Extract<ModelRoute, { kind: "key" }> | OwnOpenRouterRoute }
  | { ok: false; problem: ModelKeyProblem; provider: ModelKeyProvider };

/** The way to a model someone picked on the OpenAI or Anthropic key they saved.
 *  Null when they have none for that model, and OpenRouter serves it as always.
 *  A saved key that doesn't work is a problem to tell them about: the reply
 *  never moves to another way of paying by itself. Nor does it when a key was
 *  removed or saved after it was sent (`ownKey`, sentOn.ts). That goes for their
 *  OpenRouter key too, but only for a message that was sent on it: without that
 *  record, OpenRouter serves it as always. */
export async function resolveDirectRoute(
  ctx: ActionCtx,
  { userId, slug, ownKey }: { userId: string; slug: string | undefined; ownKey?: ModelKeyProvider | null },
): Promise<DirectRoute | null> {
  if (ownKey === null) return null;
  if (ownKey === "openrouter") {
    const saved = await loadSavedKey(ctx, userId, ownKey);
    if (saved?.status === "valid") {
      return { ok: true, route: { kind: "openrouter", apiKey: saved.apiKey, source: "user" } };
    }
    const isHeld = saved?.status === "paused" || saved?.status === "workspace_off";
    return { ok: false, problem: isHeld ? `key_${saved.status}` : "key_gone", provider: ownKey };
  }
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
