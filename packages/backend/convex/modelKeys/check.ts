import { checkAnthropicKey, checkOpenAiKey } from "./listModels";
import { checkOpenRouterKey, type KeyCheck } from "./openrouter";
import { KEY_PROVIDERS } from "./providers";
import type { ModelKeyProvider } from "./tables";

/* One check for each provider, none of which costs anything. */

/** `not_allowed`: a real key that can't be used the way we would use it. */
export type ProviderCheck = KeyCheck | "not_allowed";

const CHECKS: Record<ModelKeyProvider, (apiKey: string) => Promise<ProviderCheck>> = {
  openrouter: checkOpenRouterKey,
  openai: checkOpenAiKey,
  anthropic: checkAnthropicKey,
};

export const checkKey = (provider: ModelKeyProvider, apiKey: string) => CHECKS[provider](apiKey);

/** Why the provider turned a key down, in words the person can act on. */
export function refusalMessage(
  provider: ModelKeyProvider,
  check: "invalid" | "not_allowed",
): string {
  const { name, keysPage } = KEY_PROVIDERS[provider];
  if (check === "invalid") {
    return `${name} didn't accept that key. Copy a fresh one from ${keysPage}.`;
  }
  if (provider === "anthropic") {
    return `Anthropic won't let that key list models. Use a key made for one workspace, from ${keysPage}.`;
  }
  return `${name} won't let that key list models, which is how we check it. Give it that permission at ${keysPage}, or make a new key there.`;
}
