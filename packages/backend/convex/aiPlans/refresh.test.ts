/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { AccessEndedError, createAccessGate, gatedFetch } from "../membership/accessGate";
import schema from "../schema";
import { actionCtx, consoleText, randomKeyB64, STAND_IN_URL, startStandIn, stubPlanEnv } from "./standIn.fixtures";
import { usableToken } from "./refresh";
import { planFetch } from "./request";
import type { PlanOwner } from "./tables";
import { sealTokens, unseal } from "./vault";

/* Keeping a connected plan's token fresh, and putting it on model requests. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const ANN: PlanOwner = { userId: "ann", provider: "chatgpt" };
const MODEL_URL = `${STAND_IN_URL}/chatgpt/responses`;
const HOUR_MS = 60 * 60_000;

async function connected(t: T, { expiresInMs = HOUR_MS, canRefresh = true } = {}) {
  const refreshToken = canRefresh ? "secret-refresh-0" : undefined;
  const tokens = { accessToken: "secret-access-0", refreshToken, expiresAt: Date.now() + expiresInMs };
  const sealed = await sealTokens(ANN, tokens);
  return await t.run((ctx) =>
    ctx.db.insert("aiPlanConnections", { ...ANN, state: { kind: "connected", ...sealed }, createdAt: Date.now() }),
  );
}
const row = (t: T) => t.run((ctx) => ctx.db.query("aiPlanConnections").first());
const token = (t: T) => usableToken(actionCtx(t), ANN);

let written: () => string;
beforeEach(() => {
  stubPlanEnv();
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

describe("a token for the next request", () => {
  test("one that still works is used as it is", async () => {
    const t = setup();
    startStandIn();
    await connected(t);
    expect(await token(t)).toBe("secret-access-0");
    expect(fetch).not.toHaveBeenCalled();
  });

  test("two at once make one refresh, and both get the new token", async () => {
    const t = setup();
    const provider = startStandIn();
    await connected(t, { expiresInMs: -1 });
    provider.beforeTokens = () => new Promise((resolve) => setTimeout(resolve, 600));
    expect(await Promise.all([token(t), token(t)])).toEqual(["secret-access-1", "secret-access-1"]);
    expect(provider.refreshed).toEqual(["secret-refresh-0"]);
    expect((await row(t))?.refreshing).toBeUndefined();
  });

  test("the refresh token it got back is the one it uses next", async () => {
    const t = setup();
    const provider = startStandIn();
    provider.lifetimeSeconds = 1;
    const id = await connected(t, { expiresInMs: -1 });
    const refresh = async () => {
      const { state } = (await row(t))!;
      if (state.kind !== "connected") throw new Error("not connected");
      await t.run((ctx) => ctx.db.patch(id, { state: { ...state, expiresAt: Date.now() - 1 } }));
      provider.lifetimeSeconds = 3600;
      return await token(t);
    };
    await refresh();
    await refresh();
    expect(provider.refreshed).toEqual(["secret-refresh-0", "secret-refresh-1"]);
  });

  test("refused: the tokens go, and the person is asked to sign in again", async () => {
    const t = setup();
    const provider = startStandIn();
    provider.refresh = "refused";
    await connected(t, { expiresInMs: -1 });
    await expect(token(t)).rejects.toMatchObject({ problem: "needs_reconnect" });
    expect((await row(t))?.state).toEqual({ kind: "needs_reconnect" });
    await expect(token(t)).rejects.toMatchObject({ problem: "needs_reconnect" });
    expect(provider.refreshed).toHaveLength(1);
  });

  test("an outage keeps the connection, and the next replies don't all ask again", async () => {
    const t = setup();
    const provider = startStandIn();
    provider.refresh = "down";
    await connected(t, { expiresInMs: -1 });
    for (let i = 0; i < 3; i += 1) await expect(token(t)).rejects.toMatchObject({ problem: "no_answer" });
    expect(provider.refreshed).toHaveLength(1);
    expect((await row(t))?.state.kind).toBe("connected");

    provider.refresh = "works";
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 });
    expect(await token(t)).toBe("secret-access-1");
  });

  test("an outage while the old token still works for a moment: it's used", async () => {
    const t = setup();
    const provider = startStandIn();
    provider.refresh = "down";
    await connected(t, { expiresInMs: 30_000 });
    expect(await token(t)).toBe("secret-access-0");
  });

  test("without a refresh token it lasts until it expires, then asks to sign in again", async () => {
    const t = setup();
    startStandIn();
    const id = await connected(t, { expiresInMs: 30_000, canRefresh: false });
    expect(await token(t)).toBe("secret-access-0");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31_000 });
    await expect(token(t)).rejects.toMatchObject({ problem: "needs_reconnect" });
    expect((await t.run((ctx) => ctx.db.get(id)))?.state.kind).toBe("needs_reconnect");
  });

  test("whoever held the lease died: the next one takes over once it has run out", async () => {
    const t = setup();
    startStandIn();
    const id = await connected(t, { expiresInMs: -1 });
    await t.run((ctx) => ctx.db.patch(id, { refreshing: { lease: "gone", until: Date.now() - 1, failed: false } }));
    expect(await token(t)).toBe("secret-access-1");
  });

  test("a slow refresh that lost its lease changes nothing", async () => {
    const t = setup();
    startStandIn();
    const id = await connected(t, { expiresInMs: -1 });
    await t.run((ctx) => ctx.db.patch(id, { refreshing: { lease: "newer", until: Date.now() + 1_000, failed: false } }));
    const before = await row(t);
    const late = { id, lease: "older", accessTokenCipher: "late", expiresAt: Date.now() + HOUR_MS };
    expect(await t.mutation(internal.aiPlans.refresh.save, late)).toBe("too_late");
    expect(await row(t)).toEqual(before);
  });

  test("disconnected during a refresh: the new tokens are revoked, not saved", async () => {
    const t = setup();
    const provider = startStandIn();
    const id = await connected(t, { expiresInMs: -1 });
    provider.beforeTokens = () => t.run((ctx) => ctx.db.delete(id));
    await expect(token(t)).rejects.toMatchObject({ problem: "not_connected" });
    expect(await row(t)).toBeNull();
    expect(provider.revoked).toEqual(["secret-refresh-1"]);
  });

  test("a new encryption key in front of the old one: nobody has to sign in again", async () => {
    const t = setup();
    const provider = startStandIn();
    provider.rotates = false;
    const [older, newer] = [process.env.AI_PLAN_ENCRYPTION_KEY!, randomKeyB64()];
    const id = await connected(t);
    vi.stubEnv("AI_PLAN_ENCRYPTION_KEY", `${newer}, ${older}`);
    expect(await token(t)).toBe("secret-access-0");

    /* One refresh later the old key isn't needed, even for a refresh token
       that stayed the same. */
    const { state } = (await row(t))!;
    if (state.kind !== "connected") throw new Error("not connected");
    await t.run((ctx) => ctx.db.patch(id, { state: { ...state, expiresAt: Date.now() - 1 } }));
    expect(await token(t)).toBe("secret-access-1");
    vi.stubEnv("AI_PLAN_ENCRYPTION_KEY", newer);
    expect(await token(t)).toBe("secret-access-1");
    const { state: after } = (await row(t))!;
    if (after.kind !== "connected") throw new Error("not connected");
    expect(await unseal(ANN, "refresh", after.refreshTokenCipher!)).toBe("secret-refresh-0");
  });

  test("a new encryption key and the old one gone: the person is asked to sign in again", async () => {
    const t = setup();
    startStandIn();
    await connected(t);
    vi.stubEnv("AI_PLAN_ENCRYPTION_KEY", randomKeyB64());
    await expect(token(t)).rejects.toMatchObject({ problem: "needs_reconnect" });
    expect((await row(t))?.state.kind).toBe("needs_reconnect");
  });
});

describe("a model request", () => {
  const allowed = gatedFetch(createAccessGate(async () => true));

  test("carries the person's own token, and nothing else changes", async () => {
    const t = setup();
    const provider = startStandIn();
    await connected(t);
    const send = planFetch(actionCtx(t), ANN, allowed);
    const response = await send(MODEL_URL, { method: "POST", body: "{}", headers: { Authorization: "Bearer other", "X-Kept": "yes" } });
    expect(response.ok).toBe(true);
    expect(provider.asked).toEqual(["Bearer secret-access-0"]);
    const [, init] = vi.mocked(fetch).mock.calls.at(-1)!;
    expect(new Headers(init?.headers).get("X-Kept")).toBe("yes");
    expect(init).toMatchObject({ method: "POST", body: "{}", redirect: "manual" });
  });

  test("a token never goes to another address", async () => {
    const t = setup();
    startStandIn();
    await connected(t);
    const send = planFetch(actionCtx(t), ANN, allowed);
    for (const address of ["https://example.com/chatgpt/responses", "http://plans.test.invalid/chatgpt/responses", `${STAND_IN_URL}.example.com/`]) {
      await expect(send(address)).rejects.toThrow("only goes to its own provider");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  test("a reply that is running stops with its next request once the provider is switched off", async () => {
    const t = setup();
    const provider = startStandIn();
    await connected(t);
    const send = planFetch(actionCtx(t), ANN, allowed);
    await send(MODEL_URL);
    vi.stubEnv("FES_AI_PLANS", "grok,claude");
    await expect(send(MODEL_URL)).rejects.toMatchObject({ problem: "off" });
    expect(provider.asked).toHaveLength(1);
  });

  test("the same when the plan is disconnected", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    const provider = startStandIn();
    await connected(t);
    const send = planFetch(actionCtx(t), ANN, allowed);
    await send(MODEL_URL);
    await t.withIdentity({ subject: "ann" }).mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
    await expect(send(MODEL_URL)).rejects.toMatchObject({ problem: "not_connected" });
    expect(provider.asked).toHaveLength(1);
  });

  test("and when the person's access has ended", async () => {
    const t = setup();
    const provider = startStandIn();
    await connected(t);
    const send = planFetch(actionCtx(t), ANN, gatedFetch(createAccessGate(async () => false)));
    await expect(send(MODEL_URL)).rejects.toThrow(AccessEndedError);
    expect(provider.asked).toEqual([]);
  });
});
