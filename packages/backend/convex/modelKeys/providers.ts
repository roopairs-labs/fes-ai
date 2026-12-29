import type { ModelKeyProvider } from "./tables";

/* What each provider is called and where its keys are made. The web app reads
   this too, so it holds nothing that only the server may know. */

/** In the order Settings lists them. */
export const MODEL_KEY_PROVIDERS: readonly ModelKeyProvider[] = ["openrouter", "openai", "anthropic"];

export const KEY_PROVIDERS: Record<
  ModelKeyProvider,
  { name: string; keysPage: string; keyStart: string }
> = {
  openrouter: { name: "OpenRouter", keysPage: "openrouter.ai/keys", keyStart: "sk-or-…" },
  openai: { name: "OpenAI", keysPage: "platform.openai.com/api-keys", keyStart: "sk-…" },
  anthropic: { name: "Anthropic", keysPage: "platform.claude.com/keys/api-keys", keyStart: "sk-ant-…" },
};
