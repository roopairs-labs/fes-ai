import { APICallError, RetryError } from "ai";

import type { DirectProvider } from "../inference/directModel";
import { ProviderStreamError } from "../inference/turnErrors";
import { KEY_PROVIDERS } from "./providers";

/* Why OpenAI or Anthropic wouldn't answer on someone's own key, when the key
   itself still works (rejection.ts has the ones that don't).
   https://developers.openai.com/api/docs/guides/error-codes
   https://platform.claude.com/docs/en/api/errors */

const BILLING_PAGES: Record<DirectProvider, string> = {
  openai: "platform.openai.com/settings/organization/billing",
  anthropic: "platform.claude.com/settings/billing",
};

const OUT_OF_MONEY_CODES = /^(insufficient_quota|billing_error|credit_balance_exhausted|enforced_spend_limit_reached|\w+_(spend|usage)_limit_exceeded)$/;
/* Anthropic says these two with a plain 400. */
const OUT_OF_MONEY_WORDS = /credit balance|spend limit|usage limits/i;

type Refusal = { status?: number; codes: unknown[]; message: string };

type ErrorBody = {
  error?: { type?: unknown; code?: unknown; details?: { error_code?: unknown } | null };
};

function readRefusal(error: unknown): Refusal | null {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  if (last instanceof ProviderStreamError) {
    return { status: last.statusCode, codes: [last.code], message: last.message };
  }
  if (!APICallError.isInstance(last)) return null;
  const said = readBody(last.responseBody).error;
  return {
    status: last.statusCode,
    codes: [said?.type, said?.code, said?.details?.error_code],
    message: last.message,
  };
}

function readBody(body: string | undefined): ErrorBody {
  try {
    return (JSON.parse(body ?? "") as ErrorBody | null) ?? {};
  } catch {
    return {};
  }
}

/** What to tell someone whose key was fine but whose account, or the key's
 *  permissions, stopped the reply. Null when it failed for another reason. */
export function directRefusalMessage(provider: DirectProvider, error: unknown): string | null {
  const refusal = readRefusal(error);
  if (!refusal) return null;
  const { status, codes, message } = refusal;
  const { name, keysPage } = KEY_PROVIDERS[provider];
  const has = (pattern: RegExp) =>
    codes.some((code) => typeof code === "string" && pattern.test(code));

  if (
    status === 402 ||
    has(OUT_OF_MONEY_CODES) ||
    (status === 400 && OUT_OF_MONEY_WORDS.test(message))
  ) {
    return `Your ${name} account is out of credit or at its spending limit. Check it at ${BILLING_PAGES[provider]}, or pick another model.`;
  }
  if (status === 429 || has(/^(rate_limit_exceeded|rate_limit_error|slow_down)$/)) {
    return `${name} is limiting how much your key can do right now. Wait a minute and try again, or pick another model.`;
  }
  if (status === 401 || status === 403 || status === 404 || has(/^(model_not_found|permission_error|not_found_error)$/)) {
    return `${name} won't let your key use this model. Check what the key is allowed to do at ${keysPage}, or pick another model.`;
  }
  return null;
}
