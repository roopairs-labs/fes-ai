import { vi } from "vitest";

import type { ActionCtx } from "../_generated/server";
import { planNotice } from "./notice";
import type { AiPlanProvider } from "./tables";

/* The other side of standIn.ts: a provider that answers as a test tells it to,
   and remembers what it was asked. Its tokens say "secret", so a test can look
   for them anywhere they shouldn't be. */

export const STAND_IN_URL = "https://plans.test.invalid";

export type SignInSays = "authorization_pending" | "slow_down" | "access_denied" | "expired_token" | "approved" | "down";

export function startStandIn() {
  let made = 0;
  const state = {
    signIn: "authorization_pending" as SignInSays,
    refresh: "works" as "works" | "refused" | "down",
    revoke: "works" as "works" | "down",
    lifetimeSeconds: 3600,
    /** Whether a refresh comes with a new refresh token. */
    rotates: true,
    /** Runs before new tokens are handed out. */
    beforeTokens: async () => {},
    refreshed: [] as string[],
    revoked: [] as string[],
    /** Every request to the model, by the token it came with. */
    asked: [] as string[],
    polls: 0,
  };
  const tokens = (withRefresh = true) => {
    made += 1;
    return Response.json({
      access_token: `secret-access-${made}`,
      ...(withRefresh ? { refresh_token: `secret-refresh-${made}` } : {}),
      expires_in: state.lifetimeSeconds,
      plan: "Plus",
    });
  };
  const refuse = (error: string) => Response.json({ error }, { status: 400 });

  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { origin, pathname } = new URL(String(input));
    if (origin !== STAND_IN_URL) throw new Error(`Nothing here answers for ${origin}.`);
    const fields = new URLSearchParams(String(init?.body ?? ""));
    switch (pathname.split("/")[2]) {
      case "device":
        return Response.json({
          device_code: "secret-device",
          user_code: "ABCD-1234",
          verification_uri: `${STAND_IN_URL}/activate`,
          interval: 5,
          expires_in: 900,
        });
      case "token": {
        if (fields.get("grant_type") === "device_code") {
          state.polls += 1;
          if (state.signIn === "down") throw new TypeError("network down");
          if (state.signIn !== "approved") return refuse(state.signIn);
          await state.beforeTokens();
          return tokens();
        }
        state.refreshed.push(fields.get("refresh_token")!);
        await state.beforeTokens();
        if (state.refresh === "down") throw new TypeError("network down");
        return state.refresh === "works" ? tokens(state.rotates) : refuse("invalid_grant");
      }
      case "revoke":
        if (state.revoke === "down") return new Response("down", { status: 503 });
        state.revoked.push(fields.get("token")!);
        return new Response(null, { status: 200 });
      default:
        state.asked.push(new Headers(init?.headers).get("Authorization") ?? "nothing");
        return Response.json({ ok: true });
    }
  }));
  return state;
}

/** What `connect` takes from someone who has just agreed to the notice. */
export const agreed = (provider: AiPlanProvider) => ({ provider, wording: planNotice(provider).version });

export function randomKeyB64(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
}

export function stubPlanEnv(plans = "chatgpt,grok,claude") {
  vi.stubEnv("FES_AI_PLANS", plans);
  vi.stubEnv("FES_AI_PLANS_STAND_IN", STAND_IN_URL);
  vi.stubEnv("AI_PLAN_ENCRYPTION_KEY", randomKeyB64());
}

/* convex-test has no bare ActionCtx, so its calls go through the harness. */
export function actionCtx(t: { query: unknown; mutation: unknown }): ActionCtx {
  return { runQuery: t.query, runMutation: t.mutation } as unknown as ActionCtx;
}

/** Everything written to the console from here on, as text. */
export function consoleText(): () => string {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  return () => JSON.stringify(spies.map((spy) => spy.mock.calls.map((call) => call.map(String))));
}
