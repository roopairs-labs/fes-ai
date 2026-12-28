/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import { deliver, userDeleted, WEBHOOK_SECRET } from "../membership/clerkWebhook.fixtures";
import { activateSeat } from "../membership/guard";
import { as, code, mirror, seedAcme, seedWorkspace, setup, type T } from "../membership/invites.fixtures";
import { OAUTH_FLOW_TTL_MS } from "../mcpOAuthFlow";
import { SEAT_ENDED_RETRY_DELAYS_MS } from "./rows";

/* When someone's seat ends, their app connections end with it. Cat has one of
   each kind: Gmail through Composio, an app she signed in to directly, and a
   server of her own with a saved key. The providers are stand-ins that keep
   what they were asked. */

const COMPOSIO = "https://backend.composio.dev/api/v3.1";
const APP = "https://app.example.com";
const ACCOUNT = `${COMPOSIO}/connected_accounts/ca_1`;
const SESSION = `${COMPOSIO}/tool_router/session/trs_1`;

/** What each provider was asked, in order. */
let asked: string[];
/** An answer other than the usual one, by request. */
let answers: Record<string, () => Response>;
/** Every token that was sent anywhere to be revoked. */
let revoked: string[];
const down = () => new Response("down", { status: 503 });
const signInDetails = (extra: object = { revocation_endpoint: `${APP}/revoke` }) => () =>
  Response.json({
    issuer: APP,
    authorization_endpoint: `${APP}/authorize`,
    token_endpoint: `${APP}/token`,
    ...extra,
  });

const DETAILS = `GET ${APP}/.well-known/oauth-authorization-server`;
const REVOKE_ACCOUNT = `POST ${ACCOUNT}/revoke`;
const DELETE_ACCOUNT = `DELETE ${ACCOUNT}`;
const DELETE_SESSION = `DELETE ${SESSION}`;
const REVOKE_SIGN_IN = `POST ${APP}/revoke`;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "test-only-placeholder");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa("k".repeat(32)));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  asked = [];
  revoked = [];
  answers = {};
  const usual: Record<string, () => Response> = {
    [DETAILS]: signInDetails(),
    [REVOKE_ACCOUNT]: () =>
      Response.json({
        revoked_tokens: ["access_token", "refresh_token"],
        connected_account: { id: "ca_1", status: "REVOKED" },
      }),
    [DELETE_ACCOUNT]: () => Response.json({ success: true }),
    [DELETE_SESSION]: () => Response.json({ success: true }),
    [REVOKE_SIGN_IN]: () => new Response(null, { status: 200 }),
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${String(input)}`;
    const token = new URLSearchParams(String(init?.body ?? "")).get("token");
    if (token) revoked.push(token);
    const answer = answers[request] ?? usual[request];
    if (!answer) return new Response("not found", { status: 404 });
    asked.push(request);
    return answer();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.runAllTimers());
/** Only what is due by then. */
async function pass(t: T, ms: number) {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}

type Kind = "gmail" | "direct" | "own";

async function connect(t: T, userId: string, { account = "ca_1", session = "trs_1" } = {}) {
  const [access, refresh, key] = await Promise.all(["access-1", "refresh-1", "a-key"].map((secret) => encryptSecret(secret)));
  return await t.run(async (ctx) => {
    const now = Date.now();
    const base = { userId, enabled: true, createdAt: now, updatedAt: now };
    const connected: Record<Kind, Id<"mcpServers">> = {
      gmail: await ctx.db.insert("mcpServers", {
        ...base,
        name: "Gmail",
        url: `https://backend.composio.dev/tool_router/${session}/mcp`,
        composio: {
          toolkit: "gmail",
          status: "connected",
          connectedAccountId: account,
          pinnedAccountId: account,
          sessionId: session,
        },
      }),
      direct: await ctx.db.insert("mcpServers", {
        ...base,
        name: "Work orders",
        url: APP,
        authMode: "oauth",
        oauth: {
          clientId: "fes-ai",
          authorizationEndpoint: `${APP}/authorize`,
          tokenEndpoint: `${APP}/token`,
          accessTokenCipher: access,
          refreshTokenCipher: refresh,
          connected: true,
        },
      }),
      own: await ctx.db.insert("mcpServers", {
        ...base,
        name: "Tracker",
        url: "https://tracker.example.com/mcp",
        authMode: "headers",
        headers: [{ key: "Authorization", valueCipher: key! }],
      }),
    };
    return connected;
  });
}

async function start() {
  const t = setup();
  const { seats } = await seedAcme(t);
  await mirror(t, "cat", "cat@acme.test");
  const connected = await connect(t, "cat");
  return { t, seats, connected };
}

const remove = (t: T, by: string, seat: Id<"memberships">) =>
  as(t, by).mutation(api.membership.members.remove, { membershipId: seat });
async function deleteAccount(t: T, subject: string) {
  const answer = await deliver(t, userDeleted(subject, Date.now() + 1), { id: `msg_deleted_${subject}` });
  expect(answer.status).toBe(200);
}
const usable = async (t: T, userId: string) =>
  (await t.query(internal.artifactData.userServers, { userId })).map(({ name }) => name);
const rowsOf = <Table extends "mcpServers" | "composioCleanup" | "endedSignIns" | "mcpOAuthFlows" | "integrationScanFlows">(
  t: T,
  table: Table,
) => t.run(async (ctx) => (await ctx.db.query(table).collect()) as Doc<Table>[]);

describe("a seat that ends", () => {
  test.each([
    ["removed", (t: T, seat: Id<"memberships">) => remove(t, "ann", seat)],
    ["left", (t: T, seat: Id<"memberships">) => remove(t, "cat", seat)],
    ["account deleted", (t: T) => deleteAccount(t, "cat")],
  ])("%s: every connection is gone at once, then revoked and deleted", async (_how, end) => {
    const { t, seats } = await start();
    expect(await usable(t, "cat")).toEqual(["Gmail", "Work orders", "Tracker"]);

    await end(t, seats.cat!);
    // Before anything in the background has run.
    expect(asked).toEqual([]);
    expect(await rowsOf(t, "mcpServers")).toEqual([]);

    await settle(t);
    expect(asked.indexOf(REVOKE_ACCOUNT)).toBeGreaterThanOrEqual(0);
    expect(asked.indexOf(DELETE_ACCOUNT)).toBeGreaterThan(asked.indexOf(REVOKE_ACCOUNT));
    expect(asked).toContain(DELETE_SESSION);
    expect(revoked).toEqual(["refresh-1", "access-1"]);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
  });

  test("closes sign-ins that were still open", async () => {
    const { t, seats, connected } = await start();
    await t.run(async (ctx) => {
      const open = { userId: "cat", codeVerifier: "v", redirectUri: "https://x.test/back", createdAt: Date.now() };
      await ctx.db.insert("mcpOAuthFlows", { ...open, serverId: connected.own, state: "one" });
      await ctx.db.insert("integrationScanFlows", {
        ...open,
        state: "two",
        url: APP,
        clientId: "fes-ai",
        tokenEndpoint: `${APP}/token`,
        status: "pending",
      });
    });
    await remove(t, "ann", seats.cat!);
    expect(await rowsOf(t, "mcpOAuthFlows")).toEqual([]);
    expect(await rowsOf(t, "integrationScanFlows")).toEqual([]);
  });

  test("leaves everyone else's connections, and a new role changes nothing", async () => {
    const { t, seats } = await start();
    await connect(t, "bob", { account: "ca_2", session: "trs_2" });
    await as(t, "ann").mutation(api.membership.members.setRole, { membershipId: seats.bob!, role: "member" });
    await remove(t, "ann", seats.cat!);
    await settle(t);
    expect(await usable(t, "bob")).toEqual(["Gmail", "Work orders", "Tracker"]);
    expect(asked.filter((request) => /ca_2|trs_2/.test(request))).toEqual([]);
  });

  test("removing someone twice is refused, and asks no provider again", async () => {
    const { t, seats } = await start();
    await remove(t, "ann", seats.cat!);
    await settle(t);
    const once = [...asked];
    expect(await code(remove(t, "ann", seats.cat!))).toBe("NOT_FOUND");
    await deleteAccount(t, "cat");
    await settle(t);
    expect(asked).toEqual(once);
  });

  test("joining another company, or coming back, starts with no connections", async () => {
    const { t, seats, connected } = await start();
    const { workspaceId: beta } = await seedWorkspace(t, "Beta Refrigeration", [["gus", "owner"]]);
    await remove(t, "ann", seats.cat!);
    // In again before anything has been revoked.
    const seat = { userId: "cat", email: "cat@acme.test", role: "member" as const };
    const { _id } = await t.run((ctx) => activateSeat(ctx, { ...seat, workspaceId: beta }));
    const nothing = async () => {
      expect(await usable(t, "cat")).toEqual([]);
      expect(await as(t, "cat").query(api.mcpServers.listServers, {})).toEqual([]);
      expect((await as(t, "cat").query(api.connectors.overview.overview, {})).connections).toEqual([]);
    };
    await nothing();
    await settle(t);
    await nothing();
    expect(
      await as(t, "cat").action(api.mcpServers.testConnection, { id: connected.own, url: "https://tracker.example.com/mcp" })
        .catch((error: { data: string }) => error.data),
    ).toBe("That server doesn't exist anymore.");

    await remove(t, "gus", _id);
    const acme = (await t.run((ctx) => ctx.db.get(seats.cat!)))!.workspaceId;
    await t.run((ctx) => activateSeat(ctx, { ...seat, workspaceId: acme }));
    await nothing();
  });
});

describe("a provider that is down", () => {
  test("is asked again until it answers, also after hours", async () => {
    const { t, seats } = await start();
    answers = { [REVOKE_ACCOUNT]: down, [DETAILS]: down };
    await remove(t, "ann", seats.cat!);
    for (const delay of [0, ...SEAT_ENDED_RETRY_DELAYS_MS.slice(0, 4)]) await pass(t, delay + 10);
    expect(asked.filter((request) => request === REVOKE_ACCOUNT)).toHaveLength(5);
    expect(asked).not.toContain(DELETE_ACCOUNT);
    expect(revoked).toEqual([]);
    expect(await rowsOf(t, "endedSignIns")).toHaveLength(1);
    expect(await rowsOf(t, "mcpServers")).toEqual([]);

    answers = {};
    await settle(t);
    expect(asked.at(-1)).toBeDefined();
    expect(asked).toContain(DELETE_ACCOUNT);
    expect(revoked).toEqual(["refresh-1", "access-1"]);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
    expect((await rowsOf(t, "composioCleanup")).map(({ revokeState }) => revokeState)).toEqual(["removed"]);
  });

  test("for good: our copy still goes after the last try", async () => {
    const { t, seats } = await start();
    answers = { [REVOKE_ACCOUNT]: down, [REVOKE_SIGN_IN]: down };
    await remove(t, "ann", seats.cat!);
    await settle(t);
    const tries = SEAT_ENDED_RETRY_DELAYS_MS.length + 1;
    expect(asked.filter((request) => request === REVOKE_ACCOUNT)).toHaveLength(tries);
    expect(asked.filter((request) => request === DELETE_ACCOUNT)).toHaveLength(1);
    expect(revoked.filter((token) => token === "refresh-1")).toHaveLength(tries);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
  });

  test("a run that died is started again by the sweep", async () => {
    const { t } = await start();
    await t.run((ctx) =>
      ctx.db.insert("endedSignIns", {
        serverUrl: APP,
        clientId: "fes-ai",
        tokenEndpoint: `${APP}/token`,
        attempts: 2,
        nextAttemptAt: Date.now() - 60 * 60_000,
        createdAt: Date.now() - 2 * 60 * 60_000,
      }),
    );
    expect(await t.mutation(internal.connectors.signInRevoke.sweep, {})).toBe(1);
    expect(await t.mutation(internal.connectors.signInRevoke.sweep, {})).toBe(0);
    await settle(t);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
  });
});

describe("a provider that can't revoke", () => {
  test("Composio says so: the account is deleted all the same, after one try", async () => {
    const { t, seats } = await start();
    answers = { [REVOKE_ACCOUNT]: () => Response.json({ error: { message: "not supported" } }, { status: 400 }) };
    await remove(t, "ann", seats.cat!);
    await settle(t);
    expect(asked.filter((request) => /ca_1/.test(request))).toEqual([REVOKE_ACCOUNT, DELETE_ACCOUNT]);
  });

  test("our own key refused by Composio is not the end of it", async () => {
    const { t, seats } = await start();
    answers = { [REVOKE_ACCOUNT]: () => new Response("{}", { status: 401 }) };
    await remove(t, "ann", seats.cat!);
    await pass(t, 10);
    expect(asked).not.toContain(DELETE_ACCOUNT);
    answers = {};
    await settle(t);
    expect(asked).toContain(DELETE_ACCOUNT);
  });

  test.each([
    ["it has no address for it", signInDetails({}), []],
    ["the address isn't public", signInDetails({ revocation_endpoint: "https://127.0.0.1/revoke" }), []],
    ["the address is on another site", signInDetails({ revocation_endpoint: "https://other.example.com/revoke" }), []],
    ["the address can't be read", signInDetails({ revocation_endpoint: "revoke" }), []],
    [
      "its sign-in moved to another site",
      signInDetails({ token_endpoint: "https://other.example.com/token", revocation_endpoint: `${APP}/revoke` }),
      [],
    ],
  ])("a direct app, because %s: no token is sent and our copy goes", async (_why, details, tokens) => {
    const { t, seats } = await start();
    answers = { [DETAILS]: details };
    await remove(t, "ann", seats.cat!);
    await settle(t);
    expect(revoked).toEqual(tokens);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
  });

  test.each([
    ["says no", () => new Response("{}", { status: 400 })],
    ["sends it somewhere else", () => new Response(null, { status: 307, headers: { location: "https://elsewhere.example.com" } })],
  ])("a direct app that %s is asked once", async (_what, answer) => {
    const { t, seats } = await start();
    answers = { [REVOKE_SIGN_IN]: answer };
    await remove(t, "ann", seats.cat!);
    await settle(t);
    expect(revoked).toEqual(["refresh-1", "access-1"]);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
  });
});

describe("tokens that can't be saved", () => {
  const flow = (serverId: Id<"mcpServers">, state: string) => ({
    userId: "cat",
    serverId,
    state,
    codeVerifier: "verifier",
    redirectUri: "https://example.convex.site/mcp/oauth/callback",
    createdAt: Date.now(),
  });

  async function refused(t: T, serverId: Id<"mcpServers">) {
    const [accessTokenCipher, refreshTokenCipher] = await Promise.all(["access-2", "refresh-2"].map((secret) => encryptSecret(secret)));
    const flowId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("mcpOAuthFlows", flow(serverId, "state-1"));
      await ctx.db.delete(id);
      return id;
    });
    const answer = await t.mutation(internal.mcpOAuthFlow.completeOAuth, {
      flowId,
      serverId,
      accessTokenCipher: accessTokenCipher!,
      refreshTokenCipher,
      issued: { userId: "cat", url: APP, clientId: "fes-ai", tokenEndpoint: `${APP}/token` },
    });
    expect(answer).toBe("stale");
    await settle(t);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
  }

  test("are revoked when the seat has ended", async () => {
    const { t, seats, connected } = await start();
    await remove(t, "ann", seats.cat!);
    await settle(t);
    revoked = [];
    await refused(t, connected.direct);
    expect(revoked).toEqual(["refresh-2", "access-2"]);
  });

  test("are revoked when the person has disconnected or removed the app", async () => {
    const { t, connected } = await start();
    await as(t, "cat").mutation(api.mcpOAuthFlow.disconnectOAuth, { id: connected.direct });
    await refused(t, connected.direct);
    expect(revoked).toEqual(["refresh-2", "access-2"]);

    revoked = [];
    await t.run((ctx) => ctx.db.delete(connected.direct));
    await refused(t, connected.direct);
    expect(revoked).toEqual(["refresh-2", "access-2"]);
  });

  test("are left alone while the person is signed in to the same app, or signing in again", async () => {
    const { t, connected } = await start();
    await refused(t, connected.direct);

    // Added again, as a new server.
    const removed = connected.direct;
    connected.direct = await t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(removed))!;
      await ctx.db.delete(_id);
      return await ctx.db.insert("mcpServers", row);
    });
    await refused(t, removed);

    await as(t, "cat").mutation(api.mcpOAuthFlow.disconnectOAuth, { id: connected.direct });
    await t.run((ctx) => ctx.db.insert("mcpOAuthFlows", flow(connected.direct, "state-2")));
    await refused(t, connected.direct);
    expect(revoked).toEqual([]);
  });

  test("are revoked when the person started signing in again, but too long ago to finish", async () => {
    const { t, connected } = await start();
    await as(t, "cat").mutation(api.mcpOAuthFlow.disconnectOAuth, { id: connected.direct });
    const createdAt = Date.now() - OAUTH_FLOW_TTL_MS - 1;
    await t.run((ctx) => ctx.db.insert("mcpOAuthFlows", { ...flow(connected.direct, "state-2"), createdAt }));
    await refused(t, connected.direct);
    expect(revoked).toEqual(["refresh-2", "access-2"]);
  });

  test("aren't sent on a later try once the person has signed in again", async () => {
    const { t, seats } = await start();
    answers = { [REVOKE_SIGN_IN]: down };
    await remove(t, "ann", seats.cat!);
    await pass(t, 10);
    expect(revoked).not.toEqual([]);
    revoked = [];
    answers = {};
    await connect(t, "cat", { account: "ca_2", session: "trs_2" });
    await settle(t);
    expect(revoked).toEqual([]);
    expect(await rowsOf(t, "endedSignIns")).toEqual([]);
  });
});

test("a person who disconnects an app themselves keeps the short retries", async () => {
  const { t, connected } = await start();
  answers = { [REVOKE_ACCOUNT]: down };
  await as(t, "cat").action(api.connectors.flow.disconnect, { serverId: connected.gmail, revoke: true });
  await settle(t);
  expect(asked.filter((request) => request === REVOKE_ACCOUNT)).toHaveLength(4);
  expect(asked).not.toContain(DELETE_ACCOUNT);
});
