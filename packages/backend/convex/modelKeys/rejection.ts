import { APICallError, RetryError } from "ai";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { bestEffort } from "../inference/bestEffort";
import { decryptSecret } from "../inference/crypto";
import { ImageGenerationHttpError } from "../inference/image";
import { checkKey } from "./check";
import type { ModelKeyProblem } from "./resolve";
import type { ModelKeyProvider, ModelKeyStatus } from "./tables";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation">;

/* Every provider answers 401 for a key it won't take: revoked, disabled or
   expired. At OpenRouter no credits is a 402, and a budget, guardrail,
   moderation or region block is a 403. The key still works then, so those are
   left alone. refusals.ts has OpenAI's and Anthropic's.
   https://openrouter.ai/docs/api_reference/errors-and-debugging */
function isUnauthorized(error: unknown): boolean {
  if (error instanceof ImageGenerationHttpError || error instanceof Response) {
    return error.status === 401;
  }
  const last = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(last) && last.statusCode === 401;
}

/** Marks the saved key, unless it was replaced or removed since. */
async function markSavedKey(
  ctx: Ctx,
  {
    userId,
    provider,
    apiKey,
    ...result
  }: {
    userId: string;
    provider: ModelKeyProvider;
    apiKey: string;
    status?: ModelKeyStatus;
    refusedAt: number;
  },
): Promise<void> {
  const row = await ctx.runQuery(internal.modelKeys.manage.keyForResolver, {
    userId,
    provider,
  });
  if (!row || (await decryptSecret(row.keyCipher, "modelKeys")) !== apiKey) return;
  await ctx.runMutation(internal.modelKeys.manage.recordCheck, {
    id: row._id,
    keyCipher: row.keyCipher,
    ...result,
  });
}

/** Whether a request failed because the provider refused the user's own key,
 *  and what to tell them. Null means it failed for another reason. `error` is
 *  what the call threw, or the failed response of a plain fetch. A provider
 *  key the user linked inside OpenRouter can be refused with a 401 too, and so
 *  can a key that isn't allowed to do this, so checking the key again settles
 *  it. Marking the saved key is best effort, and done before this returns so
 *  the message queued behind the failed reply doesn't start on it. */
export async function rejectedKeyProblem(
  ctx: Ctx,
  {
    error,
    userId,
    key,
  }: {
    error: unknown;
    userId: string;
    key: { apiKey: string; source: "user" | "deployment"; provider?: ModelKeyProvider };
  },
): Promise<ModelKeyProblem | null> {
  if (key.source !== "user" || !isUnauthorized(error)) return null;
  const refusedAt = Date.now();
  const provider = key.provider ?? "openrouter";
  const check = await checkKey(provider, key.apiKey);
  if (check === "valid") return null;

  const answered = check !== "unreachable";
  const status = answered ? "invalid" : "unverified";
  console.warn("model_key_rejected", { userId, provider, status });
  await bestEffort(
    "model key status",
    markSavedKey(ctx, {
      userId,
      provider,
      apiKey: key.apiKey,
      refusedAt,
      ...(answered ? { status } : {}),
    }),
  );
  return `key_${status}`;
}
