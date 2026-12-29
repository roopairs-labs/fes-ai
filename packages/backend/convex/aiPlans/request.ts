import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { readJsonCapped } from "../inference/urlSafety";
import { PlanError } from "./problems";
import { dropToken, usableToken } from "./refresh";
import { providerFor } from "./switches";
import type { PlanOwner } from "./tables";

/**
 * A fetch for a model client that puts the person's token on every request.
 * Each one first reads the switch and the connection again, so a reply that is
 * already running stops with its next step once the provider is switched off or
 * the plan disconnected. A refused token is refreshed and tried once more.
 * Throws a PlanError when it's the plan that can't go on, and leaves every
 * other failure to the model client. `send` is the access gate's fetch
 * (membership/accessGate.ts).
 */
export function planFetch(ctx: ActionCtx, owner: PlanOwner, send: typeof fetch): typeof fetch {
  const { userId, provider } = owner;

  const ask = async (input: RequestInfo | URL, init: RequestInit | undefined, token: string) => {
    const address = new URL(input instanceof Request ? input.url : input);
    const plan = providerFor(provider);
    if (!plan) throw new PlanError(provider, "off");
    if (address.origin !== plan.apiOrigin) {
      throw new Error("A plan's token only goes to its own provider.");
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("Authorization", `Bearer ${token}`);
    for (const [name, value] of Object.entries(plan.requestHeaders?.(token) ?? {})) headers.set(name, value);
    return await send(input, { ...init, headers, redirect: "manual" });
  };

  const isTokenRefused = async (response: Response) => {
    if (response.status === 401) return true;
    const plan = providerFor(provider);
    if (response.ok || !plan?.refusesToken) return false;
    const body = await readJsonCapped(response.clone()).catch(() => null);
    return plan.refusesToken(response.status, body);
  };

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const token = await usableToken(ctx, owner);
    let response = await ask(input, init, token);
    if (await isTokenRefused(response)) {
      await response.body?.cancel();
      const newer = await usableToken(ctx, owner, token);
      response = await ask(input, init, newer);
      if (await isTokenRefused(response)) {
        await response.body?.cancel();
        await dropToken(ctx, owner, newer);
        throw new PlanError(provider, "needs_reconnect");
      }
    }
    if (response.ok) return response;

    /* A page where data should be is a bot check, or the provider being down. */
    if (response.headers.get("Content-Type")?.includes("text/html")) {
      await response.body?.cancel();
      throw new PlanError(provider, "no_answer");
    }
    const body = await readJsonCapped(response.clone()).catch(() => null);
    const refusal = providerFor(provider)?.readRefusal?.(response.status, body, response.headers);
    if (!refusal) return response;
    await response.body?.cancel();
    if (refusal.kind === "limit_reached" && refusal.until) {
      await ctx.runMutation(internal.aiPlans.connections.limited, { userId, provider, until: refusal.until });
    }
    throw new PlanError(provider, refusal.kind);
  }) as typeof fetch;
}
