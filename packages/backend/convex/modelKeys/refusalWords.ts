import type { DirectProvider } from "../inference/directNames";
import { KEY_PROVIDERS } from "./providers";

/* What a reply says when OpenAI or Anthropic wouldn't answer on a key that
   itself works (refusals.ts). The web app reads this too, to tell these replies
   from other failures, so it holds only words. */

const BILLING_PAGES: Record<DirectProvider, string> = {
  openai: "platform.openai.com/settings/organization/billing",
  anthropic: "platform.claude.com/settings/billing",
};

const WORDS = {
  out_of_money: (provider: DirectProvider) =>
    `Your ${KEY_PROVIDERS[provider].name} account is out of credit or at its spending limit. Check it at ${BILLING_PAGES[provider]}, or pick another model.`,
  busy: (provider: DirectProvider) =>
    `${KEY_PROVIDERS[provider].name} is limiting how much your key can do right now. Wait a minute and try again, or pick another model.`,
  not_allowed: (provider: DirectProvider) =>
    `${KEY_PROVIDERS[provider].name} won't let your key use this model. Check what the key is allowed to do at ${KEY_PROVIDERS[provider].keysPage}, or pick another model.`,
  no_answer: (provider: DirectProvider) =>
    `${KEY_PROVIDERS[provider].name} couldn't answer this request. Try again, or pick another model.`,
};

export const keyRefusalWords = (provider: DirectProvider, why: keyof typeof WORDS) => WORDS[why](provider);

/** Whether a failed reply's text is one of these. */
export const isKeyRefusal = (content: string) =>
  Object.values(WORDS).some((say) => say("openai") === content || say("anthropic") === content);
