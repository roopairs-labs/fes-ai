import { APICallError, RetryError } from "ai";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { bestEffort } from "../inference/bestEffort";
import { decryptSecret } from "../inference/crypto";
import { ImageGenerationHttpError } from "../inference/image";
import { checkOpenRouterKey } from "./openrouter";
import type { ModelKeyProblem, ResolvedModelKey } from "./resolve";
import type { ModelKeyStatus } from "./tables";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation">;

/* OpenRouter answers 401 for a key it won't take: revoked, disabled or
   expired. No credits is a 402, and a budget, guardrail, moderation or region
   block is a 403. The key still works then, so those are left alone.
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
    apiKey,
    ...result
  }: { userId: string; apiKey: string; status?: ModelKeyStatus; refusedAt: number },
): Promise<void> {
  const row = await ctx.runQuery(internal.modelKeys.manage.keyForResolver, {
    userId,
    provider: "openrouter",
  });
  if (!row || (await decryptSecret(row.keyCipher, "modelKeys")) !== apiKey) return;
  await ctx.runMutation(internal.modelKeys.manage.recordCheck, {
    id: row._id,
    keyCipher: row.keyCipher,
    ...result,
  });
}

/** Whether a request failed because OpenRouter refused the user's own key,
 *  and what to tell them. Null means it failed for another reason. `error` is
 *  what the call threw, or the failed response of a plain fetch. A provider
 *  key the user linked inside OpenRouter can be refused with a 401 too, so
 *  the key info endpoint settles which key it was. Marking the saved key is
 *  best effort, and done before this returns so the message queued behind the
 *  failed reply doesn't start on it. */
export async function rejectedKeyProblem(
  ctx: Ctx,
  {
    error,
    userId,
    key,
  }: {
    error: unknown;
    userId: string;
    key: Extract<ResolvedModelKey, { ok: true }>;
  },
): Promise<ModelKeyProblem | null> {
  if (key.source !== "user" || !isUnauthorized(error)) return null;
  const refusedAt = Date.now();
  const check = await checkOpenRouterKey(key.apiKey);
  if (check === "valid") return null;

  const answered = check === "invalid";
  const status = answered ? "invalid" : "unverified";
  console.warn("model_key_rejected", { userId, provider: "openrouter", status });
  await bestEffort(
    "model key status",
    markSavedKey(ctx, {
      userId,
      apiKey: key.apiKey,
      refusedAt,
      ...(answered ? { status } : {}),
    }),
  );
  return `key_${status}`;
}
