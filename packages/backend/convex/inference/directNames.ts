/* Which catalog models OpenAI and Anthropic serve themselves, and under what
   name (directModel.ts asks them). */

export type DirectProvider = "openai" | "anthropic";
export type DirectModel = { provider: DirectProvider; modelId: string };

/* Not served under this name by the maker, or not made for a chat with tools. */
const OPENAI_ELSEWHERE = /^gpt-oss|image|audio|search-preview|deep-research/;
const ANTHROPIC_ELSEWHERE = /^claude-3|-fast$/;

/** The maker's own name for a model the catalog lists by its OpenRouter slug.
 *  Null when the maker can't serve it, or when the slug is a variant that only
 *  OpenRouter has (":free"). */
export function directModelFor(slug: string): DirectModel | null {
  const [, provider, name] = /^(openai|anthropic)\/([\w.-]+)$/.exec(slug) ?? [];
  if (!name) return null;
  if (provider === "openai") {
    if (OPENAI_ELSEWHERE.test(name)) return null;
    return { provider, modelId: name.endsWith("-chat") ? `${name}-latest` : name };
  }
  if (ANTHROPIC_ELSEWHERE.test(name)) return null;
  const modelId = name.replaceAll(".", "-");
  return {
    provider: "anthropic",
    modelId: /-4$/.test(modelId) ? `${modelId}-0` : modelId,
  };
}
