import { readJsonCapped } from "../inference/urlSafety";

/* Ask OpenRouter whether a key works, without spending anything. The key
   is only placed in the Authorization header. A 200 is a yes only when
   the body is the key-info object that endpoint documents. HTML, or any
   other 200, is not a yes. */

const KEY_INFO_URL = "https://openrouter.ai/api/v1/key";
const CHECK_TIMEOUT_MS = 8_000;

export type KeyCheck = "valid" | "invalid" | "unreachable";

type KeyInfo = {
  label?: unknown;
  is_management_key?: unknown;
  is_provisioning_key?: unknown;
};

function keyInfo(body: unknown): KeyInfo | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return data as KeyInfo;
}

export async function confirmOpenRouterKey(apiKey: string): Promise<KeyCheck> {
  let response: Response;
  try {
    response = await fetch(KEY_INFO_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch {
    return "unreachable";
  }
  if (response.status === 401 || response.status === 403) return "invalid";
  if (!response.ok) return "unreachable";
  const info = keyInfo(await readJsonCapped(response).catch(() => null));
  if (!info || typeof info.label !== "string" || info.label.length === 0) return "unreachable";
  if (info.is_management_key === true || info.is_provisioning_key === true) return "invalid";
  return "valid";
}
