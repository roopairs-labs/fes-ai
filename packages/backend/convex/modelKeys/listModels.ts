import { readJsonCapped } from "../inference/urlSafety";
import type { ProviderCheck } from "./check";

/* Ask OpenAI or Anthropic whether a key works by listing its models, which
   costs nothing. It can't tell whether the account has money left. The key is
   only ever placed in the Authorization header; nothing here logs it or
   returns it, and nothing the provider writes back is passed on. */

const OPENAI_MODELS_URL = "https://api.openai.com/v1/models";
const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models?limit=1";
const ANTHROPIC_VERSION = "2026-10-21";
const CHECK_TIMEOUT_MS = 8_000;

type Answer = { status: number; refusal: string | null };

/** Null when nothing came back. `refusal` is the provider's own error text,
 *  and null when the answer isn't one of theirs, as from a proxy in between. */
async function listModels(url: string, headers: Record<string, string>): Promise<Answer | null> {
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
  } catch {
    return null;
  }
  if (response.ok) {
    await response.body?.cancel().catch(() => {});
    return { status: response.status, refusal: null };
  }
  const body = (await readJsonCapped(response).catch(() => null)) as {
    error?: { message?: unknown };
  } | null;
  const message = body?.error?.message;
  return { status: response.status, refusal: typeof message === "string" ? message : null };
}

function readAnswer(answer: Answer | null): ProviderCheck {
  if (!answer) return "unreachable";
  if (answer.status >= 200 && answer.status < 300) return "valid";
  if (answer.status === 401) return "invalid";
  if (answer.status === 403 && answer.refusal !== null) return "not_allowed";
  return "unreachable";
}

/** A restricted key without permission to list models gets a 403.
 *  https://developers.openai.com/api/docs/guides/error-codes */
export async function checkOpenAiKey(apiKey: string): Promise<ProviderCheck> {
  return readAnswer(await listModels(OPENAI_MODELS_URL, { Authorization: `Bearer ${apiKey}` }));
}

/** A key that isn't tied to one workspace gets a 400 asking which one, and we
 *  have none to name.
 *  https://platform.claude.com/docs/en/manage-claude/api-keys#select-a-workspace */
export async function checkAnthropicKey(apiKey: string): Promise<ProviderCheck> {
  const answer = await listModels(ANTHROPIC_MODELS_URL, {
    Authorization: `Bearer ${apiKey}`,
    "anthropic-version": ANTHROPIC_VERSION,
  });
  if (answer?.status === 400 && answer.refusal?.includes("workspace")) return "not_allowed";
  return readAnswer(answer);
}
