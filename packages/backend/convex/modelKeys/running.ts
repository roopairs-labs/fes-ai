import { RetryError } from "ai";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { Hold } from "../aiPlans/controls";
import { KEY_PROVIDERS } from "./providers";
import type { ModelKeyProvider } from "./tables";

/* A reply is handed a saved key once, when it starts. This is what stops its
   later requests when the key is turned off meanwhile. */

export class KeyHeldError extends Error {
  constructor(
    readonly provider: ModelKeyProvider,
    readonly hold: Hold,
  ) {
    super(`Your ${KEY_PROVIDERS[provider].name} key is turned off.`);
    this.name = "KeyHeldError";
  }
}

/** A fetch for a model client on someone's own key, which asks before every
 *  request whether the key may still be used. `send` is the access gate's
 *  fetch (membership/accessGate.ts). */
export function keyFetch(
  ctx: Pick<ActionCtx, "runQuery">,
  { userId, provider }: { userId: string; provider: ModelKeyProvider },
  send: typeof fetch,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const row = await ctx.runQuery(internal.modelKeys.manage.keyForResolver, { userId, provider });
    if (row?.held) throw new KeyHeldError(provider, row.held);
    return await send(input, init);
  }) as typeof fetch;
}

/** What to tell someone whose reply was stopped by keyFetch, or null when
 *  something else failed. */
export function heldKeyOf(error: unknown) {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  return last instanceof KeyHeldError
    ? { problem: `key_${last.hold}` as const, provider: last.provider }
    : null;
}
