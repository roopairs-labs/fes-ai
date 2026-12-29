import { planName } from "./providers";
import type { AiPlanProvider } from "./tables";

/* What someone reads and agrees to before connecting a plan. The browser shows
   it and the server saves which version they saw, so both read it from here.
   The version comes from the words themselves: change one, and nobody has
   agreed to the new notice yet. */

const grayArea = (plan: string, company: string) =>
  `This is a gray area. FES AI isn't an official partner of ${plan}, and ${company} could block this or limit your account. It uses your own plan, and you can disconnect any time.`;

const WARNINGS: Record<AiPlanProvider, string> = {
  chatgpt: grayArea("ChatGPT", "OpenAI"),
  grok: grayArea("Grok", "xAI"),
  claude:
    "Anthropic's terms don't allow apps like FES AI to use your Claude plan, so Anthropic could block this or limit your account. It uses your own plan, and you can disconnect any time.",
};

/** Where the page people sign in on doesn't name FES AI, they hear that first. */
const PAGE_NAMES: Partial<Record<AiPlanProvider, string>> = {
  chatgpt: "OpenAI's page will name Codex, its own tool, instead of FES AI.",
};

/** FNV-1a: short and the same everywhere. It tells versions apart, nothing more. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function planNotice(provider: AiPlanProvider) {
  const name = planName(provider);
  const pageNames = PAGE_NAMES[provider];
  const paragraphs = [
    WARNINGS[provider],
    ...(pageNames ? [pageNames] : []),
    `Your messages go to ${name} under your own account's privacy settings.`,
  ];
  const agreement = `I've read this and want to connect my ${name} plan.`;
  return { version: fingerprint([...paragraphs, agreement].join("\n")), paragraphs, agreement };
}
