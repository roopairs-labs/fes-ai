import type { ActionCtx } from "../_generated/server";
import { PlanError } from "./problems";
import { usableToken } from "./refresh";
import { providerFor } from "./switches";
import type { PlanOwner } from "./tables";

/**
 * A fetch for a model client that puts the person's token on every request.
 * Each one first reads the switch and the connection again, so a reply that is
 * already running stops with its next step once the provider is switched off or
 * the plan disconnected. `send` is the access gate's fetch
 * (membership/accessGate.ts).
 */
export function planFetch(ctx: ActionCtx, owner: PlanOwner, send: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const token = await usableToken(ctx, owner);
    const address = new URL(input instanceof Request ? input.url : input);
    const apiOrigin = providerFor(owner.provider)?.apiOrigin;
    if (!apiOrigin) throw new PlanError(owner.provider, "off");
    if (address.origin !== apiOrigin) {
      throw new Error("A plan's token only goes to its own provider.");
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("Authorization", `Bearer ${token}`);
    return await send(input, { ...init, headers, redirect: "manual" });
  }) as typeof fetch;
}
