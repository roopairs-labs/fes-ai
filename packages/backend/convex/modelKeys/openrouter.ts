import { readJsonCapped } from "../inference/urlSafety";

/* Ask OpenRouter whether a key works, without spending anything. The key is
   only ever placed in the Authorization header; nothing here logs it or
   returns it. */

const KEY_INFO_URL = "https://openrouter.ai/api/v1/key";
const CHECK_TIMEOUT_MS = 8_000;

export type KeyCheck = "valid" | "invalid" | "unreachable";

export async function checkOpenRouterKey(apiKey: string): Promise<KeyCheck> {
  let response: Response;
  try {
    response = await fetch(KEY_INFO_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch {
    return "unreachable";
  }
  if (response.status === 401) return "invalid";
  const body = (await readJsonCapped(response).catch(() => null)) as Answer | null;
  if (response.status === 403 && isRefusal(body?.error)) return "invalid";
  // Anything without the key's details isn't OpenRouter's answer about it, as
  // when a page comes back from something in between.
  if (!response.ok || !isKeyInfo(body?.data)) return "unreachable";
  // A management key can create keys but can't run a model.
  return body.data.is_management_key ? "invalid" : "valid";
}

type Answer = { data?: unknown; error?: unknown };
type KeyInfo = { label: string; is_management_key?: boolean };

function isKeyInfo(data: unknown): data is KeyInfo {
  const { label, is_management_key: management } = (data ?? {}) as Record<string, unknown>;
  return typeof label === "string" && label !== "" && (management === undefined || typeof management === "boolean");
}

/** OpenRouter's errors repeat the status as a number, next to a message. */
function isRefusal(error: unknown): boolean {
  const { code, message } = (error ?? {}) as Record<string, unknown>;
  return code === 403 && typeof message === "string";
}
