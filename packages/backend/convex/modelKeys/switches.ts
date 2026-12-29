import { MODEL_KEY_PROVIDERS } from "./providers";
import type { ModelKeyProvider } from "./tables";

/** Whether keys for this provider can be saved and checked here. OpenRouter's
 *  always can. FES_OWN_KEYS, a comma list, names the others that are on, and
 *  empty means neither. Removing a saved key never asks. */
export function isKeyProviderOn(provider: ModelKeyProvider): boolean {
  if (provider === "openrouter") return true;
  const listed = (process.env.FES_OWN_KEYS ?? "").toLowerCase().split(",");
  return listed.some((entry) => entry.trim() === provider);
}

export const providersOn = () => MODEL_KEY_PROVIDERS.filter(isKeyProviderOn);
