import { ConvexError } from "convex/values";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { decryptSecret } from "../inference/crypto";
import { checkKey } from "./check";
import type { ModelKeyProvider, ModelKeyStatus } from "./tables";

/* Which OpenRouter key serves a request. One rule, used by every caller that
   runs a model on a user's behalf:
     1. the user's own key, if OpenRouter accepted it;
     2. else the deployment's OPENROUTER_API_KEY, if set;
     3. else a reason the caller turns into "add a key in Settings". */

export type StoredUserKey =
  | { status: "valid"; apiKey: string }
  | { status: Exclude<ModelKeyStatus, "valid"> };

export type ModelKeyProblem =
  | "no_key"
  /** No key of their own, and the shared one doesn't serve locked chats. */
  | "locked_no_key"
  | "key_invalid"
  | "key_unverified"
  /** Sent to run on their OpenAI or Anthropic key, which can't answer it any
   *  more: removed, switched off, or the model has left the catalog. */
  | "key_gone";

export type ResolvedModelKey =
  | { ok: true; apiKey: string; source: "user" | "deployment" }
  | { ok: false; problem: ModelKeyProblem };

export function pickOpenRouterKey({
  userKey,
  deploymentKey,
}: {
  userKey: StoredUserKey | null;
  deploymentKey: string | undefined;
}): ResolvedModelKey {
  if (userKey?.status === "valid") {
    return { ok: true, apiKey: userKey.apiKey, source: "user" };
  }
  if (deploymentKey) {
    return { ok: true, apiKey: deploymentKey, source: "deployment" };
  }
  if (!userKey) return { ok: false, problem: "no_key" };
  return {
    ok: false,
    problem: userKey.status === "invalid" ? "key_invalid" : "key_unverified",
  };
}

const PROBLEM_MESSAGES: Record<ModelKeyProblem, string> = {
  no_key: "Add your OpenRouter key in Settings > Models to start chatting.",
  locked_no_key:
    "Locked chats need your own OpenRouter key. Add it in Settings > Models.",
  key_invalid:
    "OpenRouter turned down your saved key. Update it in Settings > Models to keep chatting.",
  key_unverified:
    "We couldn't check your OpenRouter key yet. Open Settings > Models and check it again.",
  key_gone: "The key this message was for can't answer it any more. Add it again in Settings > Models.",
};

export function modelKeyProblemMessage(problem: ModelKeyProblem): string {
  return PROBLEM_MESSAGES[problem];
}

/** For a caller that throws instead of writing a reply. The web app reads the
 *  code and offers Settings > Models (apps/v2/lib/model-key.ts). */
export function modelKeyError(problem: ModelKeyProblem) {
  return new ConvexError({ code: "MODEL_KEY", message: modelKeyProblemMessage(problem) });
}

/* Smuggled through an errored assistant message's content, like the billing
   sentinels (inference/billing.ts). The web app (lib/messages.ts) reads it
   and shows the add-a-key prompt with a button to Settings > Models. */
export const MODEL_KEY_SENTINEL_PREFIX = "__MODEL_KEY__:";

/** Names the provider after the problem, unless it's OpenRouter. */
export function modelKeySentinel(
  problem: ModelKeyProblem,
  provider: ModelKeyProvider = "openrouter",
): string {
  const whose = provider === "openrouter" ? "" : `:${provider}`;
  return `${MODEL_KEY_SENTINEL_PREFIX}${problem}${whose}`;
}

/** What is wrong with the key this person saved. Null when it works, or when
 *  they never saved one. For a caller the shared key can't serve. */
export async function savedKeyProblem(
  ctx: Pick<ActionCtx, "runQuery">,
  userId: string,
): Promise<ModelKeyProblem | null> {
  const row = await ctx.runQuery(internal.modelKeys.manage.keyForResolver, {
    userId,
    provider: "openrouter",
  });
  return row && row.status !== "valid" ? `key_${row.status}` : null;
}

const RECHECK_INVALID_AFTER_MS = 60_000;

/** Load and decrypt the key a person saved for a provider. An unverified one
 *  gets checked here once, so a key saved while the provider was down heals on
 *  first use. An invalid one is asked about again at most once a minute, so a
 *  good key turned down during an outage comes back on its own. */
export async function loadSavedKey(
  ctx: ActionCtx,
  userId: string,
  provider: ModelKeyProvider,
): Promise<StoredUserKey | null> {
  const row = await ctx.runQuery(internal.modelKeys.manage.keyForResolver, {
    userId,
    provider,
  });
  if (!row) return null;
  const checkedAgo = Date.now() - (row.verifiedAt ?? 0);
  if (row.status === "invalid" && checkedAgo < RECHECK_INVALID_AFTER_MS) {
    return { status: "invalid" };
  }

  let apiKey: string;
  try {
    apiKey = await decryptSecret(row.keyCipher, "modelKeys");
  } catch {
    // Rotated or missing MODEL_KEY_ENCRYPTION_KEY: the saved key is gone for
    // good, and the user has to paste it again. Never log the cipher.
    console.error("model_key_unreadable", { userId, provider });
    return { status: "invalid" };
  }

  let status: ModelKeyStatus = row.status;
  if (status !== "valid") {
    const check = await checkKey(provider, apiKey);
    const answered = check !== "unreachable";
    if (answered) status = check === "valid" ? "valid" : "invalid";
    await ctx.runMutation(internal.modelKeys.manage.recordCheck, {
      id: row._id,
      keyCipher: row.keyCipher,
      ...(answered ? { status } : {}),
    });
  }
  return status === "valid" ? { status, apiKey } : { status };
}

/** `userId` null means no user is behind the call, so only the deployment key
 *  can serve it. */
export async function resolveOpenRouterKey(
  ctx: ActionCtx,
  userId: string | null,
): Promise<ResolvedModelKey> {
  return pickOpenRouterKey({
    userKey: userId ? await loadSavedKey(ctx, userId, "openrouter") : null,
    deploymentKey: process.env.OPENROUTER_API_KEY || undefined,
  });
}
