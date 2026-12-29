import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { bestEffort } from "../inference/bestEffort";
import { readJsonCapped } from "../inference/urlSafety";
import { plainFailure } from "./failures";
import { PlanError } from "./problems";
import { dropToken, usableToken } from "./refresh";
import { providerFor } from "./switches";
import type { PlanOwner, UsageWindow } from "./tables";
import { usageChanged } from "./usage";

/** A response, what it says when that had to be read, and whether it turned the
 *  token down. */
type Answer = { response: Response; body?: unknown; tokenRefused: boolean };

/** Whether a page came back, where data should be. */
const isPage = (response: Response) =>
  response.headers.get("Content-Type")?.includes("text/html") ?? false;

/**
 * A fetch for a model client that puts the person's token on every request.
 * Each one first reads the switch and the connection again, so a reply that is
 * already running stops with its next step once the provider is switched off or
 * the plan disconnected. A refused token is refreshed and tried once more.
 * It stays with one connection, `connection` or else the first it finds, so
 * nothing asked under one sign-in is sent, or written down, under the next.
 * Throws a PlanError when it's the plan that can't go on, and leaves every
 * other failure to the model client, without the provider's words. `send` is
 * the access gate's fetch (membership/accessGate.ts).
 */
export function planFetch(
  ctx: ActionCtx,
  owner: PlanOwner,
  send: typeof fetch,
  connection?: Id<"aiPlanConnections">,
): typeof fetch {
  const { provider } = owner;
  let id = connection;
  let saved: UsageWindow[] | undefined;

  /* A reply makes many requests, so only a change is written down. */
  const noteUsage = async (to: Id<"aiPlanConnections">, headers: Headers) => {
    const windows = providerFor(provider)?.readUsage?.(headers) ?? [];
    if (windows.length === 0 || !usageChanged(saved, windows)) return;
    saved = windows;
    await bestEffort("plan usage", ctx.runMutation(internal.aiPlans.usage.save, { id: to, windows }));
  };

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

  /* What a failure says is read once, from the response itself: letting go of a
     copy would wait for the original. */
  const attempt = async (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    token: string,
  ): Promise<Answer> => {
    const response = await ask(input, init, token);
    if (response.ok) return { response, tokenRefused: false };
    if (response.status === 401 || isPage(response)) {
      await response.body?.cancel();
      return { response, tokenRefused: response.status === 401 };
    }
    const body = await readJsonCapped(response).catch(() => null);
    const tokenRefused = providerFor(provider)?.refusesToken?.(response.status, body) ?? false;
    return { response, body, tokenRefused };
  };

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const first = await usableToken(ctx, owner, { id });
    id ??= first.id;
    let answer = await attempt(input, init, first.token);
    if (answer.tokenRefused) {
      const newer = await usableToken(ctx, owner, { id, refused: first.token });
      answer = await attempt(input, init, newer.token);
      if (answer.tokenRefused) {
        await dropToken(ctx, owner, newer);
        throw new PlanError(provider, "needs_reconnect");
      }
    }
    const { response, body } = answer;
    await noteUsage(id, response.headers);
    if (response.ok) return response;

    /* A page where data should be is a bot check, or the provider being down. */
    if (isPage(response)) throw new PlanError(provider, "no_answer");
    const refusal = providerFor(provider)?.readRefusal?.(response.status, body, response.headers);
    if (!refusal) return plainFailure(provider, response, body);
    if (refusal.kind === "limit_reached" && refusal.until) {
      await ctx.runMutation(internal.aiPlans.connections.limited, { id, until: refusal.until });
    }
    throw new PlanError(provider, refusal.kind);
  }) as typeof fetch;
}
