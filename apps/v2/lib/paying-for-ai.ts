import { planName } from "@whirl/backend/convex/aiPlans/providers";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import { KEY_PROVIDERS } from "@whirl/backend/convex/modelKeys/providers";
import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";

import { CREDITS_NAME } from "@/lib/credits-name";

/* What people are told about paying for AI, at sign-up and on its page. The
   notice about a provider isn't written again here: both read notice.ts. */

export const PAYING_FOR_AI_PATH = "/about/paying-for-ai";
export const PAYING_FOR_AI_TITLE = "Paying for AI";
export const PAYING_FOR_AI_DESCRIPTION =
  "The ways to pay for AI in FES AI, what we store and how to disconnect.";

/** "ChatGPT", "ChatGPT or Grok", "ChatGPT, Grok or Claude". */
function either(names: string[]): string {
  const last = names.at(-1) ?? "";
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${last}` : last;
}
const eitherPlan = (providers: AiPlanProvider[]) => either(providers.map(planName));

export function signUpPlanLine(providers: AiPlanProvider[]): string {
  const offer = `You can use your own ${eitherPlan(providers)} plan`;
  if (!providers.includes("claude")) return `${offer}. It's a gray area.`;
  if (providers.length === 1) return `${offer}, but Anthropic's terms don't allow it.`;
  return `${offer}. It's a gray area, and Anthropic's terms don't allow it for Claude.`;
}

export const SIGN_UP_LINK = "How it works";
export const NOTICE_LINK = "How paying for AI works";

export const PAYING_FOR_AI_LEDE = "Nothing changes unless you set something up.";

export const OUR_MODELS = {
  title: "FES AI's own models",
  paragraphs: ["These are the default, and there's nothing to set up."],
  link: "See pricing",
};

export const ownPlan = (providers: AiPlanProvider[]) => ({
  title: "Your own AI plan",
  paragraphs: [
    `If you already pay for ${eitherPlan(providers)}, you can connect that plan in Settings > Models. You sign in on the provider's own page with a short code.`,
    "Then pick one of its models in the model menu, and the reply comes out of your plan. If your plan can't answer, the reply tells you. Nothing else pays for it unless you choose Use FES AI for this chat.",
    "Chat titles, summaries, voice typing, pictures and locked chats don't use it. Nobody else can use your plan, your team included.",
  ],
});

export function ownKey(providers: ModelKeyProvider[]) {
  const others = providers.filter((provider) => provider !== "openrouter");
  const paragraphs = [
    "Add your OpenRouter key in Settings > Models. While OpenRouter accepts it, FES AI uses it instead of its own, and OpenRouter bills you for what you use.",
  ];
  if (others.length) {
    const names = either(others.map((provider) => KEY_PROVIDERS[provider].name));
    paragraphs.push(
      `You can add your own ${names} key too. In the model menu, the models marked Your key run on it, and the provider bills you for what you use. Locked chats don't use it. If that key can't answer, the reply tells you, and nothing else pays for it unless you choose Use FES AI for this chat.`,
    );
  }
  return { title: "Your own API key", paragraphs };
}

export const CREDITS = {
  title: CREDITS_NAME,
  paragraphs: [
    "On a paid FES AI plan with a usage limit, your workspace can buy credits for when the included usage runs out.",
  ],
  link: "See paid plans",
};

export const WHAT_WE_STORE = {
  title: "What we store",
  paragraphs: [
    "For a connected plan: its sign-in tokens, encrypted, your plan's name, the models it can use and, when you reach a limit, when it ends. Your browser never gets the tokens.",
    "We also keep which version of the notice you agreed to, and when.",
    "For an API key: the key, encrypted, its last four characters and whether its provider accepted it. Once it's saved, the key is never sent back to your browser.",
  ],
};

export const BEFORE_YOU_CONNECT = "Before you connect a plan";

export const HOW_TO_DISCONNECT = {
  title: "How to disconnect",
  paragraphs: [
    "Open Settings > Models and choose Disconnect next to your plan. We delete the connection right away and, where the provider allows it, ask them to end the sign-in. We keep one encrypted token just long enough to ask, and delete it after a few tries even if that fails.",
    "If you leave your workspace, are removed from it or delete your account, your plans are disconnected too. The record of what you agreed to stays until you delete your account.",
    "A saved API key stays until you remove it.",
    "To remove one, choose Remove next to it in Settings > Models. That deletes our copy.",
  ],
};
