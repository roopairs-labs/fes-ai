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
  const body = (await readJsonCapped(response).catch(() => null)) as {
    data?: { is_management_key?: boolean };
    error?: unknown;
  } | null;
  if (response.status === 403 && body?.error) return "invalid";
  // Anything without the key's details isn't OpenRouter's answer about it, as
  // when a page comes back from something in between.
  if (!response.ok || !body?.data || typeof body.data !== "object") return "unreachable";
  // A management key can create keys but can't run a model.
  return body.data.is_management_key === true ? "invalid" : "valid";
}
