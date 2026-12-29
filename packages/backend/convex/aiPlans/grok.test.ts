/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { startChatgpt as startAnswers } from "./chatgpt.fixtures";
import { grok } from "./grok";
import { ADDRESS, code, oauthError, tokens } from "./grok.fixtures";
import { agreed, consoleText, stubPlanEnv } from "./standIn.fixtures";

/* Signing in to Grok with a code, keeping the sign-in alive and ending it. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

let written: () => string;
beforeEach(() => {
  stubPlanEnv();
  vi.stubEnv("FES_AI_PLANS_STAND_IN", "");
  vi.stubEnv("FES_ACCESS_MODE", "public");
  written = consoleText();
});
afterEach(() => {
  const logged = written();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(logged).not.toContain("secret-");
});

const form = (body: string) => Object.fromEntries(new URLSearchParams(body));

describe("a code", () => {
  test("is asked for in our own name, and its link carries the code", async () => {
    vi.useFakeTimers({ now: 0 });
    const asked = startAnswers({ [ADDRESS.device]: () => code({ interval: 7 }) });
    expect(await grok.startSignIn()).toEqual({
      deviceCode: "secret-device",
      userCode: "ABCD-1234",
      verificationUrl: "https://accounts.x.ai/oauth2/device?user_code=ABCD-1234",
      intervalMs: 7_000,
      expiresAt: 600_000,
    });
    expect(form(asked[0]!.body)).toEqual({
      client_id: expect.any(String),
      scope: "openid profile email offline_access grok-cli:access api:access",
      referrer: "fes_ai",
    });
    expect(asked[0]!.headers.get("User-Agent")).toBe("fes_ai");
  });

  test("uses the plain link when there is no complete one", async () => {
    startAnswers({ [ADDRESS.device]: () => code({ verification_uri_complete: undefined, interval: undefined }) });
    expect(await grok.startSignIn()).toMatchObject({
      verificationUrl: "https://accounts.x.ai/oauth2/device",
      intervalMs: 5_000,
    });
  });

  test.each<[string, () => Response]>([
    ["is refused", () => oauthError("invalid_client", 401)],
    ["is down", () => new Response("down", { status: 503 })],
    ["names no end", () => code({ expires_in: undefined })],
    ["gives no link", () => code({ verification_uri: undefined, verification_uri_complete: undefined })],
    ["shows a page", () => new Response("<html>", { headers: { "Content-Type": "text/html" } })],
  ])("isn't given when the sign-in %s", async (_, answer) => {
    startAnswers({ [ADDRESS.device]: answer });
    expect(await grok.startSignIn()).toBeNull();
  });
});

describe("waiting for the person", () => {
  const poll = (answer: () => Response) => {
    const asked = startAnswers({ [ADDRESS.token]: answer });
    return { asked, answer: grok.pollSignIn("secret-device") };
  };

  test.each<[string, number, string]>([
    ["authorization_pending", 400, "waiting"],
    ["slow_down", 400, "slow_down"],
    ["access_denied", 400, "denied"],
    ["authorization_denied", 403, "denied"],
    ["expired_token", 400, "expired"],
    ["rate_limited", 429, "slow_down"],
    ["invalid_client", 401, "no_answer"],
    ["server_error", 500, "no_answer"],
  ])("reads %s with status %i as %s", async (error, status, kind) => {
    expect(await poll(() => oauthError(error, status)).answer).toEqual({ kind });
  });

  test("no answer isn't a no", async () => {
    expect(await poll(() => { throw new TypeError("network down"); }).answer).toEqual({ kind: "no_answer" });
  });

  test("a yes comes with the tokens", async () => {
    vi.useFakeTimers({ now: 0 });
    const { asked, answer } = poll(() => tokens("1"));
    expect(await answer).toEqual({
      kind: "approved",
      tokens: { accessToken: "secret-access-1", refreshToken: "secret-refresh-1", expiresAt: 21_600_000 },
    });
    expect(form(asked[0]!.body)).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      client_id: expect.any(String),
      device_code: "secret-device",
    });
  });
});

describe("refreshing", () => {
  const refresh = (answer: () => Response) => {
    const asked = startAnswers({ [ADDRESS.token]: answer });
    return { asked, answer: grok.refresh("secret-refresh-0") };
  };

  test("gives the new refresh token when there is one", async () => {
    vi.useFakeTimers({ now: 0 });
    const { asked, answer } = refresh(() => tokens("1", { expires_in: undefined }));
    expect(await answer).toEqual({
      kind: "refreshed",
      tokens: { accessToken: "secret-access-1", refreshToken: "secret-refresh-1", expiresAt: 3_600_000 },
    });
    expect(form(asked[0]!.body)).toEqual({
      grant_type: "refresh_token",
      client_id: expect.any(String),
      refresh_token: "secret-refresh-0",
    });
  });

  test("leaves the refresh token out when none comes back, not set to nothing", async () => {
    const answer = await refresh(() => tokens("1", { refresh_token: undefined })).answer;
    expect(answer.kind === "refreshed" && "refreshToken" in answer.tokens).toBe(false);
  });

  test.each<[string, () => Response, string]>([
    ["used up or revoked", () => oauthError("invalid_grant"), "refused"],
    ["no longer a token", () => oauthError("invalid_token", 401), "refused"],
    ["met by a turned away client", () => oauthError("invalid_client", 401), "no_answer"],
    ["held up by a limit", () => oauthError("rate_limited", 429), "no_answer"],
    ["met by an outage", () => new Response("down", { status: 502 }), "no_answer"],
    ["answered with nothing", () => Response.json({}), "no_answer"],
  ])("%s", async (_, answer, kind) => {
    expect(await refresh(answer).answer).toEqual({ kind });
  });
});

test("a revoke names what it's for, and only a yes is a yes", async () => {
  let status = 200;
  const asked = startAnswers({ [ADDRESS.revoke]: () => new Response(null, { status }) });
  expect(await grok.revoke!("secret-refresh-1", "refresh")).toBe(true);
  expect(form(asked[0]!.body)).toEqual({
    token: "secret-refresh-1",
    token_type_hint: "refresh_token",
    client_id: expect.any(String),
  });
  status = 503;
  expect(await grok.revoke!("secret-access-1", "access")).toBe(false);
  expect(form(asked[1]!.body)).toMatchObject({ token_type_hint: "access_token" });
});

describe("from the code to the disconnect", () => {
  const ann = (t: T) => t.withIdentity({ subject: "ann" });
  const view = async (t: T) =>
    (await ann(t).query(api.aiPlans.connections.list, {})).find((plan) => plan.provider === "grok");
  const connect = (t: T) => ann(t).action(api.aiPlans.signIn.connect, agreed("grok"));
  async function wait(t: T, ms: number) {
    await vi.advanceTimersByTimeAsync(ms + 1);
    await t.finishInProgressScheduledFunctions();
  }

  test("waits, slows down, connects, and Disconnect revokes the refresh token", async () => {
    vi.useFakeTimers();
    let says = () => oauthError("authorization_pending");
    const asked = startAnswers({
      [ADDRESS.device]: () => code(),
      [ADDRESS.token]: () => says(),
      [ADDRESS.models]: () => Response.json({ models: [] }),
      [ADDRESS.revoke]: () => new Response(null, { status: 200 }),
    });
    const polls = () => asked.filter(({ address }) => address === ADDRESS.token).length;
    const t = setup();

    await connect(t);
    expect(await view(t)).toMatchObject({
      status: "waiting",
      userCode: "ABCD-1234",
      verificationUrl: "https://accounts.x.ai/oauth2/device?user_code=ABCD-1234",
    });
    await wait(t, 5_000);
    expect(polls()).toBe(1);

    says = () => oauthError("slow_down");
    await wait(t, 5_000);
    says = () => tokens("1");
    await wait(t, 5_000);
    await wait(t, 4_000);
    expect(polls()).toBe(3);
    await wait(t, 1_000);
    await wait(t, 1);
    expect(await view(t)).toMatchObject({ status: "connected" });
    expect(JSON.stringify(await view(t))).not.toMatch(/secret-|cipher/i);

    await ann(t).mutation(api.aiPlans.connections.disconnect, { provider: "grok" });
    await wait(t, 1);
    expect(await view(t)).toEqual({ provider: "grok", status: "not_connected" });
    const revoked = asked.filter(({ address }) => address === ADDRESS.revoke);
    expect(revoked.map(({ body }) => form(body).token)).toEqual(["secret-refresh-1"]);
  });

  test("stops at the code's own end, whatever the provider keeps saying", async () => {
    vi.useFakeTimers();
    const asked = startAnswers({
      [ADDRESS.device]: () => code({ expires_in: 30 }),
      [ADDRESS.token]: () => oauthError("authorization_pending"),
    });
    const t = setup();
    await connect(t);
    for (let passed = 0; passed < 45; passed += 5) await wait(t, 5_000);
    expect(await view(t)).toEqual({ provider: "grok", status: "failed", reason: "expired" });
    const polls = asked.filter(({ address }) => address === ADDRESS.token).length;
    expect(polls).toBeLessThanOrEqual(5);
    await wait(t, 60_000);
    expect(asked.filter(({ address }) => address === ADDRESS.token)).toHaveLength(polls);
  });
});
