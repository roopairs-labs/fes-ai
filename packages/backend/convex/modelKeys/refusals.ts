import type { DirectProvider } from "../inference/directNames";
import { readProviderRefusal } from "../inference/turnErrors";
import { keyRefusalWords } from "./refusalWords";

/* Why OpenAI or Anthropic wouldn't answer on someone's own key, when the key
   itself still works (rejection.ts has the ones that don't).
   https://developers.openai.com/api/docs/guides/error-codes
   https://platform.claude.com/docs/en/api/errors */

const OUT_OF_MONEY_CODES = /^(insufficient_quota|billing_error|credit_balance_exhausted|enforced_spend_limit_reached|\w+_(spend|usage)_limit_exceeded)$/;
/* Anthropic says these two with a plain 400. */
const OUT_OF_MONEY_WORDS = /credit balance|spend limit|usage limits/i;

export type DirectRefusal = "out_of_money" | "busy" | "not_allowed";

/** What stopped a reply on a key that was fine: the account, or what the key is
 *  allowed to do. Null when it failed for another reason. */
export function directRefusal(error: unknown): DirectRefusal | null {
  const refusal = readProviderRefusal(error);
  if (!refusal) return null;
  const { status, codes, message } = refusal;
  const has = (pattern: RegExp) => codes.some((code) => pattern.test(code));

  if (
    status === 402 ||
    has(OUT_OF_MONEY_CODES) ||
    (status === 400 && OUT_OF_MONEY_WORDS.test(message))
  ) {
    return "out_of_money";
  }
  if (status === 429 || has(/^(rate_limit_exceeded|rate_limit_error|slow_down)$/)) {
    return "busy";
  }
  if (status === 401 || status === 403 || status === 404 || has(/^(model_not_found|permission_error|not_found_error)$/)) {
    return "not_allowed";
  }
  return null;
}

/** What to tell them about it. */
export function directRefusalMessage(provider: DirectProvider, error: unknown): string | null {
  const why = directRefusal(error);
  return why && keyRefusalWords(provider, why);
}
