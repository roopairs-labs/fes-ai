/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { resolveMcpServerConfigs } from "../inference/mcpResolve";
import schema from "../schema";

// Settings > Connectors end to end against a fake Composio. No test here
// reaches the real API: `fetch` is stubbed with a router that answers like
// REST v3.1 and records every call.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };
const mallory = { subject: "user_mallory", issuer: "https://test", tokenIdentifier: "https://test|user_mallory" };
const SITE = "https://fes-test.convex.site";
const sessionUrl = (n: number) => `https://backend.composio.dev/tool_router/trs_${n}/mcp`;
const MCP_URL = sessionUrl(1);

type Call = { method: string; path: string; body: unknown; apiKey: string | null };

function fakeComposio(
  accountStatus = "ACTIVE",
  accountToolkit = "gmail",
  accountOwner = alice.subject,
) {
  const calls: Call[] = [];
  let links = 0;
  let sessions = 0;
  const pinnedSessions = new Set<string>();
  /** Sessions Composio no longer knows (link answers 404). */
  const forgotten = new Set<string>();
  /** Provider id -> how many more DELETEs answer 500 ("pin" for pinned
   *  session creates, "revoke:<id>" for revoke requests). */
  const failures = new Map<string, number>();
  /** Accounts deleted at Composio: revoke and DELETE answer 404. */
  const deletedAccounts = new Set<string>();
  /** Accounts whose toolkit can't be revoked programmatically (400). */
  const unrevokable = new Set<string>();
  /** Account -> a non-default 200 answer to revoke: an empty body, a body
   *  that isn't JSON, JSON without the REVOKED status, or these tokens. */
  const revokeReplies = new Map<
    string,
    "empty" | "malformed" | "no-status" | "other-id" | "no-id" | "201" | "204" | string[]
  >();
  const failing = (id: string) => {
    const left = failures.get(id) ?? 0;
    if (left <= 0) return false;
    failures.set(id, left - 1);
    return true;
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
  const handler = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    calls.push({
      method,
      path: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      apiKey: headers.get("x-api-key"),
    });
    const path = url.pathname.replace("/api/v3.1", "");
    if (method === "POST" && path === "/tool_router/session") {
      // Composio refuses to pin an account it doesn't know.
      const pins = (JSON.parse(String(init?.body)) as { connected_accounts?: Record<string, string[]> })
        .connected_accounts;
      if (pins && Object.values(pins).flat().some((id) => id.startsWith("ca_gone"))) {
        return json({ error: { message: "Connected account not found" } }, 400);
      }
      if (pins && failing("pin")) return json({ error: { message: "upstream down" } }, 503);
      sessions += 1;
      if (pins) pinnedSessions.add(`trs_${sessions}`);
      return json({ session_id: `trs_${sessions}`, mcp: { type: "http", url: sessionUrl(sessions) } });
    }
    if (method === "DELETE" && path.startsWith("/tool_router/session/")) {
      if (failing(path.split("/").pop()!)) return json({ error: { message: "upstream down" } }, 500);
      return json({ success: true });
    }
    if (method === "POST" && /^\/tool_router\/session\/trs_\d+\/link$/.test(path)) {
      // A pinned session can't mint links for its toolkit (documented 400).
      if (forgotten.has(path.split("/")[3]!)) {
        return json({ error: { message: "Session not found" } }, 404);
      }
      if (pinnedSessions.has(path.split("/")[3]!)) {
        return json({ error: { message: "connected account already defined" } }, 400);
      }
      links += 1;
      return json({
        link_token: `ln_${links}`,
        redirect_url: `https://connect.composio.dev/link/ln_${links}`,
        connected_account_id: `ca_${links}`,
      });
    }
    if (method === "POST" && path === "/connected_accounts/complete_auth") {
      // Composio's callback verifier: the session is alice's pending ca_1.
      const body = JSON.parse(String(init?.body)) as { session_uri?: string; user_id?: string };
      if (body.session_uri !== "su_1") return json({ error: { message: "Session not found" } }, 404);
      if (body.user_id !== accountOwner) {
        return json({ error: { message: "Callback identity verification failed" } }, 400);
      }
      return json({ connected_account_id: "ca_1", toolkit_slug: accountToolkit, status: "ACTIVE" });
    }
    if (method === "GET" && path === "/connected_accounts") {
      // The documented ownership check: filter by id, owner, toolkit, status.
      const q = url.searchParams;
      const id = q.get("connected_account_ids");
      const matches =
        q.get("user_ids") === accountOwner &&
        q.get("toolkit_slugs") === accountToolkit &&
        q.get("statuses") === accountStatus;
      return json({
        items: matches && id
          ? [{ id, status: accountStatus, user_id: accountOwner, is_disabled: false, toolkit: { slug: accountToolkit } }]
          : [],
      });
    }
    if (method === "GET" && path.startsWith("/connected_accounts/")) {
      return json({
        id: path.split("/").pop(),
        status: accountStatus,
        toolkit: { slug: accountToolkit },
      });
    }
    if (method === "POST" && /^\/connected_accounts\/[^/]+\/revoke$/.test(path)) {
      const id = path.split("/")[2]!;
      if (failing(`revoke:${id}`)) return json({ error: { message: "upstream down" } }, 500);
      if (deletedAccounts.has(id)) return json({ error: { message: "Connected account not found" } }, 404);
      if (unrevokable.has(id)) {
        return json({ error: { message: "Toolkit does not support programmatic revocation" } }, 400);
      }
      const reply = revokeReplies.get(id);
      if (reply === "empty") return new Response("", { status: 200 });
      if (reply === "malformed") return new Response("{revoked", { status: 200 });
      if (reply === "no-status") return json({ revoked_tokens: ["access_token", "refresh_token"] });
      const full = ["access_token", "refresh_token"];
      if (reply === "other-id") {
        return json({ revoked_tokens: full, connected_account: { id: "ca_someone_else", status: "REVOKED" } });
      }
      if (reply === "no-id") return json({ revoked_tokens: full, connected_account: { status: "REVOKED" } });
      if (reply === "201" || reply === "204") {
        // A valid body, but not the documented 200. (A real Response can't
        // carry a body with 204, so this hands the client the same fields.)
        const body = JSON.stringify({ revoked_tokens: full, connected_account: { id, status: "REVOKED" } });
        const status = Number(reply);
        return { ok: true, status, text: async () => body } as unknown as Response;
      }
      return json({
        revoked_tokens: reply ?? ["access_token", "refresh_token"],
        connected_account: { id, status: "REVOKED" },
      });
    }
    if (method === "DELETE" && path.startsWith("/connected_accounts/")) {
      const id = path.split("/").pop()!.split("?")[0]!;
      if (failing(id)) return json({ error: { message: "upstream down" } }, 500);
      if (deletedAccounts.has(id)) return json({ error: { message: "Connected account not found" } }, 404);
      deletedAccounts.add(id);
      return json({ success: true });
    }
    if (method === "GET" && path.startsWith("/toolkits")) {
      return json({ items: [] });
    }
    return json({ error: { message: "not faked" } }, 404);
  };
  return { calls, handler, forgotten, failures, deletedAccounts, unrevokable, revokeReplies };
}

let composio: ReturnType<typeof fakeComposio>;

beforeEach(() => {
  /* Pins and cleanups are scheduled jobs. On the real clock they run while a
     test is still looking, or land in the next one. */
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  composio = fakeComposio();
  vi.stubGlobal("fetch", vi.fn(composio.handler));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Run `effect` once, right after the first request `match` accepts. */
function afterRequest(match: (call: Call) => boolean, effect: () => Promise<unknown>) {
  let fired = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await composio.handler(input, init);
      const call = composio.calls.at(-1)!;
      if (!fired && match(call)) {
        fired = true;
        await effect();
      }
      return res;
    }),
  );
}

async function startGmail(t: ReturnType<typeof convexTest>) {
  const result = await t
    .withIdentity(alice)
    .action(api.connectors.flow.connect, { toolkit: "gmail" });
  const row = await t.run((ctx) => ctx.db.get(result.serverId));
  const install = row?.composio && "status" in row.composio ? row.composio : null;
  return { ...result, row, install };
}

function callbackUrl(params: Record<string, string>) {
  return `/composio/oauth/callback?${new URLSearchParams(params)}`;
}

describe("connect start", () => {
  test("mints the link from an unpinned link session and stores only ids, no session URL", async () => {
    const t = convexTest(schema, modules);
    const { redirectUrl, row, install } = await startGmail(t);

    expect(redirectUrl).toBe("https://connect.composio.dev/link/ln_1");
    const session = composio.calls.find((c) => c.path.endsWith("/tool_router/session"));
    expect(session?.apiKey).toBe("org-test-key");
    expect(session?.body).toMatchObject({
      user_id: "user_alice",
      toolkits: { enable: ["gmail"] },
      search: { enable: false },
      manage_connections: { enable: false },
      // No Composio Instant (paid, Composio-owned accounts) on any session.
      instant: false,
    });
    expect(session?.body).not.toHaveProperty("connected_accounts");
    const link = composio.calls.find((c) => c.path.endsWith("/link"));
    expect(link?.path).toBe("/api/v3.1/tool_router/session/trs_1/link");
    const callback = new URL((link?.body as { callback_url: string }).callback_url);
    expect(callback.origin + callback.pathname).toBe(`${SITE}/composio/oauth/callback`);
    expect(callback.searchParams.get("attempt")).toBe(install?.attempt?.id);

    // The link session is never the row's execution session.
    expect(row?.url).not.toBe(MCP_URL);
    expect(install?.sessionId).toBeUndefined();
    expect(row?.headers).toEqual([]);
    expect(install).toMatchObject({
      toolkit: "gmail",
      status: "pending",
      attempt: { connectedAccountId: "ca_1" },
    });
    expect(JSON.stringify(row)).not.toContain("org-test-key");
  });

  test("when Composio never answers, connecting ends with a sentence instead of hanging", async () => {
    const t = convexTest(schema, modules);
    const timeUp = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    onTestFinished(() => timeUp.mockRestore());
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: unknown, init?: RequestInit) =>
          new Promise((_, reject) => {
            if (init?.signal?.aborted) reject(init.signal.reason);
          }),
      ),
    );
    await expect(t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit: "gmail" })).rejects.toThrow(
      "The connection service didn't answer. Try again in a moment.",
    );
  });

  test("a second click reuses the row's one link session and replaces the attempt", async () => {
    const t = convexTest(schema, modules);
    const first = await startGmail(t);
    const second = await startGmail(t);
    expect(second.serverId).toBe(first.serverId);
    expect(composio.calls.filter((c) => c.path.endsWith("/tool_router/session"))).toHaveLength(1);
    expect(composio.calls.filter((c) => c.path.endsWith("/link")).map((c) => c.path)).toEqual([
      "/api/v3.1/tool_router/session/trs_1/link",
      "/api/v3.1/tool_router/session/trs_1/link",
    ]);
    expect(second.install).toMatchObject({ linkSessionId: "trs_1" });
    expect(second.install?.attempt?.id).not.toBe(first.install?.attempt?.id);
  });

  test("a link session Composio no longer knows is replaced once", async () => {
    const t = convexTest(schema, modules);
    await startGmail(t);
    composio.forgotten.add("trs_1");
    const { redirectUrl, install } = await startGmail(t);
    expect(redirectUrl).toBe("https://connect.composio.dev/link/ln_2");
    expect(install).toMatchObject({ linkSessionId: "trs_2", attempt: { connectedAccountId: "ca_2" } });
  });
});

/** Run every scheduled job (pins, cleanups) to completion. */
async function drain(t: ReturnType<typeof convexTest>) {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
}

async function usableNames(t: ReturnType<typeof convexTest>) {
  return (await t.query(internal.artifactData.userServers, { userId: alice.subject })).map((s) => s.name);
}

/** Sessions created at the fake Composio and never deleted. */
function liveSessions() {
  const created = composio.calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/tool_router/session"))
    .map((_, i) => `trs_${i + 1}`);
  const deleted = new Set(
    composio.calls
      .filter((c) => c.method === "DELETE" && c.path.includes("/tool_router/session/"))
      .map((c) => c.path.split("/").pop()),
  );
  return created.filter((id) => !deleted.has(id));
}

function revokeCalls(accountId: string) {
  return composio.calls.filter(
    (c) => c.method === "POST" && c.path === `/api/v3.1/connected_accounts/${accountId}/revoke`,
  );
}

async function revocations(t: ReturnType<typeof convexTest>) {
  return (await t.withIdentity(alice).query(api.connectors.overview.overview, {})).revocations.map(
    ({ toolkit, name, state }) => ({ toolkit, name, state }),
  );
}

function sessionCreates() {
  return composio.calls.filter((c) => c.method === "POST" && c.path.endsWith("/tool_router/session"));
}

async function connectAndPin(t: ReturnType<typeof convexTest>) {
  const { serverId, install } = await startGmail(t);
  const res = await t.fetch(
    callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
  );
  expect(await res.text()).toContain('"ok":true');
  await drain(t);
  return serverId;
}

describe("session pinning", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a committed account gets a session pinned to exactly it, and the row is usable only after that", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    // Connected, but not pinned yet: chat and bindings skip it.
    expect(await usableNames(t)).toEqual([]);

    await drain(t);
    const pin = sessionCreates().at(-1);
    expect(pin?.body).toMatchObject({
      user_id: "user_alice",
      toolkits: { enable: ["gmail"] },
      connected_accounts: { gmail: ["ca_1"] },
      instant: false,
    });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({
      status: "connected",
      connectedAccountId: "ca_1",
      pinnedAccountId: "ca_1",
      sessionId: "trs_2",
    });
    expect(row?.url).toBe(sessionUrl(2));
    expect(await usableNames(t)).toEqual(["Gmail"]);
  });

  test("a reconnect links from a fresh unpinned session, keeps the old pin until the new account commits, then re-pins", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);

    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    // The row's link session (trs_1, unpinned) is reused; no new session.
    const link = composio.calls.filter((c) => c.path.endsWith("/link")).at(-1);
    expect(link?.path).toBe("/api/v3.1/tool_router/session/trs_1/link");
    expect(sessionCreates()).toHaveLength(2);
    expect(sessionCreates()[0]?.body).not.toHaveProperty("connected_accounts");
    // Mid-reconnect the row still runs on its session pinned to ca_1.
    expect(await usableNames(t)).toEqual(["Gmail"]);
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    expect(pending?.url).toBe(sessionUrl(2));

    const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
    await t.fetch(callbackUrl({ server: serverId, attempt: attempt.id, connected_account_id: "ca_2" }));
    expect(await usableNames(t)).toEqual([]);
    await drain(t);

    expect(sessionCreates().at(-1)?.body).toMatchObject({ connected_accounts: { gmail: ["ca_2"] } });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({
      connectedAccountId: "ca_2",
      pinnedAccountId: "ca_2",
      sessionId: "trs_3",
      linkSessionId: "trs_1",
    });
    expect(await usableNames(t)).toEqual(["Gmail"]);
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toContain("/api/v3.1/tool_router/session/trs_2");
    expect(deletes).toContain("/api/v3.1/connected_accounts/ca_1");
  });

  test("a superseded callback can't put its account on the row's session", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    // Two reconnect clicks: the first link (ca_2) is abandoned for the second (ca_3).
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    const older = ((await t.run((ctx) => ctx.db.get(serverId)))?.composio as { attempt?: { id: string } }).attempt!;
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });

    // Composio activated ca_2 when the older link finished; the callback is refused.
    const res = await t.fetch(callbackUrl({ server: serverId, attempt: older.id, connected_account_id: "ca_2" }));
    expect(await res.text()).toContain('"ok":false');
    await drain(t);

    // The row stays on its session pinned to ca_1, which never falls back to ca_2.
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ connectedAccountId: "ca_1", pinnedAccountId: "ca_1", sessionId: "trs_2" });
    expect(await usableNames(t)).toEqual(["Gmail"]);
    const pinnedTo = sessionCreates()
      .map((c) => (c.body as { connected_accounts?: { gmail: string[] } }).connected_accounts?.gmail)
      .filter(Boolean);
    expect(pinnedTo).toEqual([["ca_1"]]);
  });

  test("a session stored before pinning isn't used, and Settings re-creates it pinned", async () => {
    const t = convexTest(schema, modules);
    const serverId = await t.run((ctx) =>
      ctx.db.insert("mcpServers", {
        userId: alice.subject,
        name: "Gmail",
        url: sessionUrl(9),
        enabled: true,
        authMode: "headers",
        headers: [],
        composio: { toolkit: "gmail", status: "connected", sessionId: "trs_9", connectedAccountId: "ca_old" },
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    expect(await usableNames(t)).toEqual([]);

    await t.withIdentity(alice).action(api.connectors.sync.refreshIfStale, {});
    await drain(t);

    expect(sessionCreates().at(-1)?.body).toMatchObject({ connected_accounts: { gmail: ["ca_old"] } });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ pinnedAccountId: "ca_old", sessionId: "trs_1" });
    expect(row?.url).toBe(sessionUrl(1));
    expect(await usableNames(t)).toEqual(["Gmail"]);
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toContain("/api/v3.1/tool_router/session/trs_9");
  });

  test("the one-time migration pins every unpinned connected row", async () => {
    const t = convexTest(schema, modules);
    const serverId = await t.run((ctx) =>
      ctx.db.insert("mcpServers", {
        userId: alice.subject,
        name: "Gmail",
        url: sessionUrl(9),
        enabled: true,
        authMode: "headers",
        headers: [],
        composio: { toolkit: "gmail", status: "connected", sessionId: "trs_9", connectedAccountId: "ca_old" },
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    expect(await t.mutation(internal.connectors.migrate.pinSessions, {})).toEqual({ queued: 1, done: true });
    await drain(t);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ pinnedAccountId: "ca_old" });
    expect(await t.mutation(internal.connectors.migrate.pinSessions, {})).toEqual({ queued: 0, done: true });
  });

  test("Composio refusing the pin asks for a reconnect instead of falling back", async () => {
    const t = convexTest(schema, modules);
    const serverId = await t.run((ctx) =>
      ctx.db.insert("mcpServers", {
        userId: alice.subject,
        name: "Gmail",
        url: sessionUrl(9),
        enabled: true,
        authMode: "headers",
        headers: [],
        composio: { toolkit: "gmail", status: "connected", sessionId: "trs_9", connectedAccountId: "ca_gone" },
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    await t.mutation(internal.connectors.migrate.pinSessions, {});
    await drain(t);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_gone" });
    expect(row?.composio).not.toHaveProperty("pinnedAccountId");
    expect(await usableNames(t)).toEqual([]);
  });

  test("Settings shows Finishing setup until the pin lands", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    const before = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(before.connections.map((c) => c.status)).toEqual(["finishing"]);
    expect(before.connections[0]?.canRevoke).toBe(true);
    await drain(t);
    const after = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(after.connections.map((c) => c.status)).toEqual(["connected"]);
  });

  test("a pin that runs out of retries asks for a reconnect instead of staying Connected", async () => {
    const t = convexTest(schema, modules);
    composio.failures.set("pin", 10);
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    await drain(t);
    // The first try and three retries (10s, 1m, 5m).
    expect(sessionCreates().filter((c) => (c.body as { connected_accounts?: unknown } | undefined)?.connected_accounts)).toHaveLength(4);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_1" });
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.connections.map((c) => c.status)).toEqual(["needs_reconnect"]);
    expect(await usableNames(t)).toEqual([]);
    // Its account is committed at Composio, so it can still be revoked.
    expect(view.connections[0]?.canRevoke).toBe(true);
    expect(
      await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true }),
    ).toBe("revoking");
    await drain(t);
    expect(revokeCalls("ca_1")).toHaveLength(1);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removed" }]);
  });

  test("disconnect deletes the pinned and link sessions and an in-flight attempt's account", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    await drain(t);
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toEqual(
      expect.arrayContaining([
        "/api/v3.1/tool_router/session/trs_1",
        "/api/v3.1/tool_router/session/trs_2",
        "/api/v3.1/connected_accounts/ca_1",
        "/api/v3.1/connected_accounts/ca_2",
      ]),
    );
    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
  });

  test("a reconnect callback landing mid-disconnect commits nothing and the row still goes", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    const attempt = ((await t.run((ctx) => ctx.db.get(serverId)))?.composio as { attempt?: { id: string } })
      .attempt!;
    let callbackBody = "";
    afterRequest(
      (c) => c.method === "DELETE" && c.path.includes("/connected_accounts/ca_1"),
      async () => {
        const res = await t.fetch(
          callbackUrl({ server: serverId, attempt: attempt.id, connected_account_id: "ca_2" }),
        );
        callbackBody = await res.text();
      },
    );
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    await drain(t);

    expect(callbackBody).toContain('"ok":false');
    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toContain("/api/v3.1/connected_accounts/ca_2");
    expect(liveSessions()).toEqual([]);
    const pinnedTo = sessionCreates()
      .map((c) => (c.body as { connected_accounts?: { gmail: string[] } }).connected_accounts?.gmail)
      .filter(Boolean);
    expect(pinnedTo).toEqual([["ca_1"]]);
  });

  test("a pin in flight when disconnect starts is refused and its session deleted", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    const attempt = ((await t.run((ctx) => ctx.db.get(serverId)))?.composio as { attempt?: { id: string } })
      .attempt!;
    // The pin for ca_2 creates its session (trs_3), then disconnect runs
    // before the pin is recorded.
    afterRequest(
      (c) =>
        c.method === "POST" &&
        c.path.endsWith("/tool_router/session") &&
        JSON.stringify(c.body).includes("ca_2"),
      () => t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId }),
    );
    await t.fetch(callbackUrl({ server: serverId, attempt: attempt.id, connected_account_id: "ca_2" }));
    await drain(t);

    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toContain("/api/v3.1/connected_accounts/ca_2");
    expect(liveSessions()).toEqual([]);
  });

  test("a pin queued before disconnect creates nothing once the row is gone", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    const attempt = ((await t.run((ctx) => ctx.db.get(serverId)))?.composio as { attempt?: { id: string } })
      .attempt!;
    // ca_2 commits and its pin is queued but hasn't run.
    await t.fetch(callbackUrl({ server: serverId, attempt: attempt.id, connected_account_id: "ca_2" }));
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    await drain(t);
    expect(sessionCreates().some((c) => JSON.stringify(c.body).includes("ca_2"))).toBe(false);

    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
    expect(liveSessions()).toEqual([]);
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toContain("/api/v3.1/connected_accounts/ca_2");
  });

  test("a failing provider delete is retried until it succeeds; the row goes at once", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    composio.failures.set("ca_1", 2);
    composio.failures.set("trs_2", 2);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
    await drain(t);
    const accountDeletes = composio.calls.filter((c) => c.method === "DELETE" && c.path.includes("ca_1"));
    expect(accountDeletes).toHaveLength(3);
    expect(accountDeletes.at(-1)?.path).toBe("/api/v3.1/connected_accounts/ca_1");
    // Revoked once, before the first delete; the retries only delete.
    expect(revokeCalls("ca_1")).toHaveLength(1);
    expect(liveSessions()).toEqual([]);
    // Only the confirmed revoke is kept, for Settings, until purged.
    const left = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
    expect(left).toMatchObject([{ providerId: "ca_1", revokeConfirmedAt: expect.any(Number), deletedAt: expect.any(Number) }]);
  });

  test("a delete that outlasts the retries stays on record", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    composio.failures.set("trs_2", 10);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    await drain(t);
    const left = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
    expect(left).toMatchObject([{ kind: "session", providerId: "trs_2", attempts: 4, lastError: expect.any(String) }]);
    expect(left[0]?.failedAt).toEqual(expect.any(Number));
    // Four tries: the first and three retries (30s, 2m, 10m).
    expect(composio.calls.filter((c) => c.method === "DELETE" && c.path.endsWith("/trs_2"))).toHaveLength(4);
  });

  test("a second disconnect joins the first, and a failed attempt-account delete still finishes", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    composio.failures.set("ca_2", 1);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    await drain(t);
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes.filter((p) => p.endsWith("/ca_2"))).toHaveLength(2);
    expect(deletes).toContain("/api/v3.1/connected_accounts/ca_1");
    expect(liveSessions()).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("composioCleanup").collect())).toEqual([]);
  });

  test("a link minted while the row is removed gets an error, and its account and session are cleaned up", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    // Disconnect lands right after Composio minted the reconnect link (ca_2).
    afterRequest(
      (c) => c.method === "POST" && c.path.endsWith("/link"),
      () => t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId }),
    );
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId }),
    ).rejects.toThrow("removed while connecting");
    await drain(t);
    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toEqual(
      expect.arrayContaining(["/api/v3.1/connected_accounts/ca_1", "/api/v3.1/connected_accounts/ca_2"]),
    );
    expect(liveSessions()).toEqual([]);
  });

  test("a cleanup whose run died before it was scheduled is re-kicked by the sweeper", async () => {
    const t = convexTest(schema, modules);
    // An entry written with no scheduled run (the worker died in between).
    const cleanupId = await t.run((ctx) =>
      ctx.db.insert("composioCleanup", {
        kind: "session",
        providerId: "trs_orphan",
        userId: alice.subject,
        attempts: 1,
        createdAt: Date.now() - 20 * 60_000,
        nextAttemptAt: Date.now() - 10 * 60_000,
      }),
    );
    // Not yet overdue by the margin: left alone.
    const fresh = await t.run((ctx) =>
      ctx.db.insert("composioCleanup", {
        kind: "session",
        providerId: "trs_fresh",
        userId: alice.subject,
        attempts: 0,
        createdAt: Date.now(),
        nextAttemptAt: Date.now() - 60_000,
      }),
    );
    expect(await t.mutation(internal.connectors.rows.sweepCleanup, {})).toBe(1);
    await drain(t);
    expect(await t.run((ctx) => ctx.db.get(cleanupId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(fresh))).not.toBeNull();
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toEqual(["/api/v3.1/tool_router/session/trs_orphan"]);
  });

  test("a retry is scheduled in the same write as its retry state, and a live lease keeps a second runner out", async () => {
    const t = convexTest(schema, modules);
    const cleanupId = await t.run((ctx) =>
      ctx.db.insert("composioCleanup", {
        kind: "session",
        providerId: "trs_x",
        userId: alice.subject,
        attempts: 0,
        createdAt: Date.now(),
        nextAttemptAt: Date.now(),
      }),
    );
    const claim = await t.mutation(internal.connectors.rows.claimCleanup, { cleanupId });
    expect(claim).toMatchObject({ providerId: "trs_x", lease: 1 });
    expect(await t.mutation(internal.connectors.rows.claimCleanup, { cleanupId })).toBeNull();
    // The sweeper skips an entry under a live lease, even when overdue.
    await t.run((ctx) => ctx.db.patch(cleanupId, { nextAttemptAt: Date.now() - 10 * 60_000 }));
    expect(await t.mutation(internal.connectors.rows.sweepCleanup, {})).toBe(0);

    await t.mutation(internal.connectors.rows.settleCleanup, {
      cleanupId,
      lease: claim!.lease,
      outcome: "transient",
      error: "503",
    });
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const queued = jobs.filter(
      (job) => job.name.includes("runProviderCleanup") && job.state.kind === "pending",
    );
    expect(queued.map((job) => (job.args[0] as { cleanupId: string }).cleanupId)).toEqual([cleanupId]);
    const entry = await t.run((ctx) => ctx.db.get(cleanupId));
    expect(entry).toMatchObject({ attempts: 1, lastError: "503" });
    expect(entry?.leaseUntil).toBeUndefined();
    expect(entry!.nextAttemptAt!).toBeGreaterThan(Date.now());
  });

  test("an orphan run that found the account in use can't drop a revoke a disconnect merged in meanwhile", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    // A late orphan cleanup for the row's own committed account.
    await t.mutation(internal.connectors.rows.queueProviderCleanup, {
      userId: alice.subject,
      items: [{ kind: "account", providerId: "ca_1" }],
    });
    const entry = (await t.run((ctx) => ctx.db.query("composioCleanup").collect())).find(
      (e) => e.providerId === "ca_1",
    )!;
    const claim = await t.mutation(internal.connectors.rows.claimCleanup, { cleanupId: entry._id });
    expect(claim).toMatchObject({ referenced: true, snapshot: { revoke: false, committed: false } });
    // Disconnect with revoke lands while that run is out: the row goes and
    // its revoke merges into the same entry.
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    // The run settles "in use" from its stale view: the entry must survive.
    await t.mutation(internal.connectors.rows.settleCleanup, {
      cleanupId: entry._id,
      lease: claim!.lease,
      outcome: "in-use",
      snapshot: claim!.snapshot,
    });
    expect(await t.run((ctx) => ctx.db.get(entry._id))).toMatchObject({ revoke: true, committed: true });
    await drain(t);
    const accountCalls = composio.calls
      .filter((c) => c.method !== "GET" && c.path.includes("/connected_accounts/ca_1"))
      .map((c) => c.method);
    expect(accountCalls).toEqual(["POST", "DELETE"]);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removed" }]);
  });

  test("an in-use settle still drops an entry whose id is in use and unchanged", async () => {
    const t = convexTest(schema, modules);
    await connectAndPin(t);
    await t.mutation(internal.connectors.rows.queueProviderCleanup, {
      userId: alice.subject,
      items: [{ kind: "account", providerId: "ca_1" }],
    });
    await drain(t);
    expect((await t.run((ctx) => ctx.db.query("composioCleanup").collect())).map((e) => e.providerId)).not.toContain(
      "ca_1",
    );
    expect(composio.deletedAccounts.has("ca_1")).toBe(false);
  });

  test("a stale run that comes back after a takeover can't settle the newer lease", async () => {
    const t = convexTest(schema, modules);
    const cleanupId = await t.run((ctx) =>
      ctx.db.insert("composioCleanup", {
        kind: "session",
        providerId: "trs_x",
        userId: alice.subject,
        attempts: 2,
        createdAt: Date.now(),
        nextAttemptAt: Date.now(),
      }),
    );
    const stale = await t.mutation(internal.connectors.rows.claimCleanup, { cleanupId });
    // Its lease runs out while its request hangs; a new run takes over.
    await t.run((ctx) => ctx.db.patch(cleanupId, { leaseUntil: Date.now() - 1 }));
    const fresh = await t.mutation(internal.connectors.rows.claimCleanup, { cleanupId });
    expect(fresh!.lease).toBe(stale!.lease + 1);

    for (const outcome of ["transient", "permanent", "deleted", "in-use"] as const) {
      expect(
        await t.mutation(internal.connectors.rows.settleCleanup, { cleanupId, lease: stale!.lease, outcome, error: "x" }),
      ).toBe("stale");
    }
    expect(
      await t.mutation(internal.connectors.rows.recordRevoke, { cleanupId, lease: stale!.lease, revokedTokens: [] }),
    ).toBe(false);
    const held = await t.run((ctx) => ctx.db.get(cleanupId));
    expect(held).toMatchObject({ attempts: 2, leaseSeq: fresh!.lease });
    expect(held?.leaseUntil).toBeGreaterThan(Date.now());
    expect(held?.failedAt).toBeUndefined();
    expect(held?.revokeConfirmedAt).toBeUndefined();

    expect(
      await t.mutation(internal.connectors.rows.settleCleanup, { cleanupId, lease: fresh!.lease, outcome: "deleted" }),
    ).toBe("settled");
    expect(await t.run((ctx) => ctx.db.get(cleanupId))).toBeNull();
  });

  test("a revoke shows as removing until Composio confirms it, then removed, and can be dismissed", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    expect(
      await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true }),
    ).toBe("revoking");
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removing" }]);
    await drain(t);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removed" }]);
    const [entry] = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
    expect(entry).toMatchObject({ revokedTokens: ["access_token", "refresh_token"] });

    await t.withIdentity(alice).mutation(api.connectors.overview.dismissRevocation, { cleanupId: entry!._id });
    expect(await revocations(t)).toEqual([]);
    // Shown for an hour, then the sweeper purges it.
    await t.run((ctx) => ctx.db.patch(entry!._id, { purgeAfter: Date.now() - 1 }));
    await t.mutation(internal.connectors.rows.sweepCleanup, {});
    expect(await t.run((ctx) => ctx.db.query("composioCleanup").collect())).toEqual([]);
  });

  test("the health check reports counts only", async () => {
    const t = convexTest(schema, modules);
    expect(await t.query(internal.connectors.migrate.health, {})).toEqual({
      connectors: {},
      connectorTotal: 0,
      unpinned: 0,
      cleanup: { pending: 0, failed: 0, revokeUnconfirmed: 0, revokeConfirmed: 0 },
      truncated: false,
    });
    const serverId = await connectAndPin(t);
    composio.unrevokable.add("ca_1");
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    await drain(t);
    const after = await t.query(internal.connectors.migrate.health, {});
    expect(after).toMatchObject({ connectorTotal: 0, cleanup: { failed: 1, revokeUnconfirmed: 1, pending: 0 } });
    expect(JSON.stringify(after)).not.toContain("ca_1");
  });

  test("a plain disconnect is not reported as a revoke", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    expect(await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId })).toBe("removed");
    await drain(t);
    expect(revokeCalls("ca_1")).toEqual([]);
    expect(await revocations(t)).toEqual([]);
  });

  test("a revoke Composio can't do for this app still deletes the account and says the revoke wasn't confirmed", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    composio.unrevokable.add("ca_1");
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    await drain(t);
    expect(composio.deletedAccounts.has("ca_1")).toBe(true);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "failed" }]);
    const [entry] = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
    expect(entry).toMatchObject({ lastError: expect.stringContaining("couldn't revoke") });
    expect(entry?.revokeConfirmedAt).toBeUndefined();
  });

  test.each(["empty", "malformed", "no-status", "other-id", "no-id", "201", "204"] as const)(
    "a revoke answer that is %s doesn't confirm; the account is still deleted",
    async (reply) => {
      const t = convexTest(schema, modules);
      const serverId = await connectAndPin(t);
      composio.revokeReplies.set("ca_1", reply);
      await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
      await drain(t);
      expect(revokeCalls("ca_1")).toHaveLength(1);
      expect(composio.deletedAccounts.has("ca_1")).toBe(true);
      expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "failed" }]);
      const [entry] = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
      expect(entry).toMatchObject({ lastError: expect.stringContaining("didn't confirm") });
      expect(entry?.revokeConfirmedAt).toBeUndefined();
    },
  );

  test.each([[["access_token"]], [[]]])(
    "a revoke reporting only %j is not shown as Access removed",
    async (tokens) => {
      const t = convexTest(schema, modules);
      const serverId = await connectAndPin(t);
      composio.revokeReplies.set("ca_1", tokens);
      await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
      await drain(t);
      expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "partial" }]);
    },
  );

  test("partial and failed revoke warnings stay until dismissed; only Access removed purges itself", async () => {
    const t = convexTest(schema, modules);
    const gmail = await connectAndPin(t);
    composio.revokeReplies.set("ca_1", ["access_token"]);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId: gmail, revoke: true });
    await drain(t);
    const [partial] = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
    expect(partial?.purgeAfter).toBeUndefined();

    // A failed one (Composio can't revoke the app) for a second toolkit.
    await t.run((ctx) =>
      ctx.db.insert("composioCleanup", {
        kind: "account",
        providerId: "ca_slack",
        userId: alice.subject,
        revoke: true,
        committed: true,
        toolkit: "slack",
        name: "Slack",
        revokeState: "failed",
        attempts: 1,
        createdAt: Date.now(),
        failedAt: Date.now(),
        deletedAt: Date.now(),
        lastError: "Composio couldn't revoke this app's access at the provider.",
      }),
    );
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
    await t.mutation(internal.connectors.rows.sweepCleanup, {});
    // Newest first.
    expect(await revocations(t)).toEqual([
      { toolkit: "slack", name: "Slack", state: "failed" },
      { toolkit: "gmail", name: "Gmail", state: "partial" },
    ]);

    await t.withIdentity(alice).mutation(api.connectors.overview.dismissRevocation, { cleanupId: partial!._id });
    expect((await revocations(t)).map((r) => r.toolkit)).toEqual(["slack"]);
  });

  test("an earlier account's unconfirmed revoke stays visible beside a newer account's Access removed", async () => {
    const t = convexTest(schema, modules);
    // Account A: disconnected with revoke; Composio can't revoke it.
    const a = await connectAndPin(t);
    composio.unrevokable.add("ca_1");
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId: a, revoke: true });
    // Account B connects before A's cleanup has run, then is fully revoked.
    const b = await t.run((ctx) =>
      ctx.db.insert("mcpServers", {
        userId: alice.subject,
        name: "Gmail",
        url: sessionUrl(9),
        enabled: true,
        authMode: "headers",
        headers: [],
        composio: {
          toolkit: "gmail",
          status: "connected",
          sessionId: "trs_9",
          connectedAccountId: "ca_b",
          pinnedAccountId: "ca_b",
        },
        createdAt: 0,
        updatedAt: 0,
      }),
    );
    await drain(t);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId: b, revoke: true });
    await drain(t);
    // Newest first: B's success, and A's warning is not shadowed by it.
    expect(await revocations(t)).toEqual([
      { toolkit: "gmail", name: "Gmail", state: "removed" },
      { toolkit: "gmail", name: "Gmail", state: "failed" },
    ]);
  });

  test("60 newer confirmed revokes can't crowd out an older unconfirmed one", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("composioCleanup", {
        kind: "account",
        providerId: "ca_a",
        userId: alice.subject,
        revoke: true,
        revokeState: "failed",
        committed: true,
        toolkit: "gmail",
        name: "Gmail",
        attempts: 1,
        createdAt: 0,
        failedAt: 0,
        deletedAt: 0,
        lastError: "x",
      });
      for (let i = 1; i <= 60; i++) {
        await ctx.db.insert("composioCleanup", {
          kind: "account",
          providerId: `ca_ok_${i}`,
          userId: alice.subject,
          revoke: true,
          revokeState: "removed",
          revokeConfirmedAt: i,
          revokedTokens: ["access_token", "refresh_token"],
          committed: true,
          toolkit: "gmail",
          name: "Gmail",
          attempts: 0,
          createdAt: i,
          deletedAt: i,
          purgeAfter: Date.now() + 60 * 60_000,
        });
      }
    });
    expect(await revocations(t)).toEqual([
      { toolkit: "gmail", name: "Gmail", state: "removed" },
      { toolkit: "gmail", name: "Gmail", state: "failed" },
    ]);
  });

  test("revokeState follows the entry: pending, then removed, partial or failed", async () => {
    const t = convexTest(schema, modules);
    const states = async () =>
      (await t.run((ctx) => ctx.db.query("composioCleanup").collect()))
        .filter((e) => e.kind === "account")
        .map((e) => e.revokeState);
    const a = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId: a, revoke: true });
    expect(await states()).toEqual(["pending"]);
    await drain(t);
    expect(await states()).toEqual(["removed"]);
  });

  test("more than 50 unresolved reminders in one state report how many are hidden", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i < 55; i++) {
        await ctx.db.insert("composioCleanup", {
          kind: "account",
          providerId: `ca_f_${i}`,
          userId: alice.subject,
          revoke: true,
          revokeState: "failed",
          committed: true,
          toolkit: "gmail",
          name: "Gmail",
          attempts: 1,
          createdAt: i,
          failedAt: i,
          deletedAt: i,
          lastError: "x",
        });
      }
    });
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.revocations).toHaveLength(50);
    expect(view.hiddenRevocations).toEqual({
      hiddenPending: 0,
      hiddenPendingCapped: false,
      hiddenSettled: 5,
      hiddenSettledCapped: false,
    });
    // The newest 50 show; the 5 oldest are the hidden ones.
    expect(Math.min(...view.revocations.map((r) => r.at))).toBe(5);
  });

  test("a failed reminder shows next to a new live connection for the same app", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("composioCleanup", {
        kind: "account",
        providerId: "ca_old",
        userId: alice.subject,
        revoke: true,
        revokeState: "failed",
        committed: true,
        toolkit: "gmail",
        name: "Gmail",
        attempts: 1,
        createdAt: 0,
        failedAt: 0,
        deletedAt: 0,
        lastError: "old",
      }),
    );
    await connectAndPin(t);
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.connections.map((c) => [c.toolkit, c.status])).toEqual([["gmail", "connected"]]);
    expect(view.revocations.map((r) => [r.toolkit, r.state])).toEqual([["gmail", "failed"]]);
  });

  test("reminders are per entry: dismissing one leaves the rest, only the newest Access removed shows, and no one else's appear", async () => {
    const t = convexTest(schema, modules);
    const entry = (
      providerId: string,
      createdAt: number,
      extra: Partial<Doc<"composioCleanup">>,
      userId = alice.subject,
    ) =>
      t.run((ctx) =>
        ctx.db.insert("composioCleanup", {
          kind: "account",
          providerId,
          userId,
          revoke: true,
          committed: true,
          toolkit: "gmail",
          name: "Gmail",
          attempts: 1,
          createdAt,
          ...extra,
        }),
      );
    const failed = { revokeState: "failed" as const, lastError: "x" };
    const removed = { revokeState: "removed" as const, revokedTokens: ["access_token" as const, "refresh_token" as const] };
    const failed1 = await entry("ca_f1", 1, { ...failed, failedAt: 1, deletedAt: 1 });
    await entry("ca_f2", 2, { ...failed, failedAt: 2, deletedAt: 2 });
    await entry("ca_r1", 3, { ...removed, revokeConfirmedAt: 3, deletedAt: 3 });
    await entry("ca_r2", 4, { ...removed, revokeConfirmedAt: 4, deletedAt: 4 });
    const mallorys = await entry("ca_m", 5, { ...failed, failedAt: 5, deletedAt: 5 }, mallory.subject);

    const shown = async () =>
      (await t.withIdentity(alice).query(api.connectors.overview.overview, {})).revocations.map((r) => r.cleanupId);
    const all = await shown();
    // Two failed reminders and one (the newest) Access removed; none of Mallory's.
    expect(all).toHaveLength(3);
    expect(all).not.toContain(mallorys);

    await t.withIdentity(alice).mutation(api.connectors.overview.dismissRevocation, { cleanupId: failed1 });
    const after = await shown();
    expect(after).toHaveLength(2);
    expect(after).not.toContain(failed1);

    // Another user can't dismiss Alice's reminder.
    await t.withIdentity(mallory).mutation(api.connectors.overview.dismissRevocation, { cleanupId: after[0]! });
    expect(await shown()).toEqual(after);
  });

  test("old dismissed entries can't hide a new failed revoke in Settings", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i < 150; i++) {
        await ctx.db.insert("composioCleanup", {
          kind: "account",
          providerId: `ca_old_${i}`,
          userId: alice.subject,
          revoke: true,
          committed: true,
          toolkit: "gmail",
          name: "Gmail",
          revokeState: "failed",
          attempts: 1,
          createdAt: i,
          failedAt: i,
          lastError: "old",
          dismissedAt: i,
        });
      }
      // Plenty of unrelated session cleanups too.
      for (let i = 0; i < 150; i++) {
        await ctx.db.insert("composioCleanup", {
          kind: "session",
          providerId: `trs_old_${i}`,
          userId: alice.subject,
          attempts: 0,
          createdAt: i,
          nextAttemptAt: Date.now() + 60 * 60_000,
        });
      }
      await ctx.db.insert("composioCleanup", {
        kind: "account",
        providerId: "ca_new",
        userId: alice.subject,
        revoke: true,
        committed: true,
        toolkit: "slack",
        name: "Slack",
        revokeState: "failed",
        attempts: 1,
        createdAt: Date.now(),
        failedAt: Date.now(),
        lastError: "new",
      });
    });
    expect(await revocations(t)).toEqual([{ toolkit: "slack", name: "Slack", state: "failed" }]);
  });

  test("health counts a delete that failed after a confirmed revoke as failed", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    composio.failures.set("ca_1", 10);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    await drain(t);
    expect((await t.query(internal.connectors.migrate.health, {})).cleanup).toEqual({
      pending: 0,
      failed: 1,
      revokeUnconfirmed: 0,
      revokeConfirmed: 1,
    });
  });

  test("a 404 on the revoke proves only that the account is gone, not that it was revoked", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    // Deleted at Composio some other way before the revoke went out.
    composio.deletedAccounts.add("ca_1");
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    await drain(t);
    expect(revokeCalls("ca_1")).toHaveLength(1);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "failed" }]);
    const [entry] = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
    expect(entry).toMatchObject({ deletedAt: expect.any(Number), lastError: expect.stringContaining("already gone") });
    expect(entry?.revokeConfirmedAt).toBeUndefined();
    // Asking again can't make it true: the account can't be revoked now.
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true }),
    ).rejects.toThrow("couldn't make sure its access was revoked");
  });

  test("a revoke that just failed is tried again only after a minute", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    const revoke = () => t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    composio.failures.set("revoke:ca_1", 4);
    await revoke();
    await drain(t);
    expect(revokeCalls("ca_1")).toHaveLength(4);

    expect(await revoke()).toBe("revoking");
    await drain(t);
    expect(revokeCalls("ca_1")).toHaveLength(4);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "failed" }]);

    vi.advanceTimersByTime(61_000);
    expect(await revoke()).toBe("revoking");
    await drain(t);
    expect(revokeCalls("ca_1")).toHaveLength(5);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removed" }]);
  });

  test("a revoke asked for after a plain disconnect revokes before the queued delete", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    expect(
      await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true }),
    ).toBe("revoking");
    await drain(t);
    const accountCalls = composio.calls
      .filter((c) => c.method !== "GET" && c.path.includes("/connected_accounts/ca_1"))
      .map((c) => c.method);
    expect(accountCalls).toEqual(["POST", "DELETE"]);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removed" }]);
  });

  test("a revoke asked for after store uninstall revokes before the queued delete too", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).mutation(api.mcpServers.removeServer, { id: serverId });
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    await drain(t);
    const accountCalls = composio.calls
      .filter((c) => c.method !== "GET" && c.path.includes("/connected_accounts/ca_1"))
      .map((c) => c.method);
    expect(accountCalls).toEqual(["POST", "DELETE"]);
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removed" }]);
  });

  test("a revoke that comes too late is reported, not claimed", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    await drain(t);
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true }),
    ).rejects.toThrow("couldn't make sure its access was revoked");
    expect(await revocations(t)).toEqual([]);
  });

  test("revokes asked for while a plain delete is in flight never read as removed", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId });
    const entry = (await t.run((ctx) => ctx.db.query("composioCleanup").collect())).find(
      (e) => e.providerId === "ca_1",
    )!;
    // A runner holds it and its plain DELETE is on the wire.
    const claim = await t.mutation(internal.connectors.rows.claimCleanup, { cleanupId: entry._id });
    expect(claim).toMatchObject({ revokeFirst: false });
    for (let i = 0; i < 2; i++) {
      expect(
        await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true }),
      ).toBe("revoking");
      expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "removing" }]);
    }
    // The plain DELETE lands: the account is gone without a revoke.
    await t.mutation(internal.connectors.rows.settleCleanup, {
      cleanupId: entry._id,
      lease: claim!.lease,
      outcome: "deleted",
    });
    expect(await revocations(t)).toEqual([{ toolkit: "gmail", name: "Gmail", state: "failed" }]);
    const kept = await t.run((ctx) => ctx.db.get(entry._id));
    expect(kept).toMatchObject({ revoke: true, lastError: expect.stringContaining("revoke") });
    expect(kept?.revokeConfirmedAt).toBeUndefined();
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true }),
    ).rejects.toThrow("couldn't make sure");
    expect(revokeCalls("ca_1")).toEqual([]);
  });

  test("store uninstall runs the same provider cleanup as disconnect", async () => {
    const t = convexTest(schema, modules);
    const serverId = await connectAndPin(t);
    await t.withIdentity(alice).mutation(api.mcpServers.removeServer, { id: serverId });
    await drain(t);
    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
    const deletes = composio.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).toContain("/api/v3.1/connected_accounts/ca_1");
    expect(liveSessions()).toEqual([]);
  });
});

describe("callback", () => {
  test("accepts the stored attempt and goes live once Composio says ACTIVE", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({
        server: serverId,
        attempt: install!.attempt!.id,
        status: "success",
        connected_account_id: "ca_1",
      }),
    );
    expect(await res.text()).toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_1" });

    // Connected at Composio; Settings says so once the session is pinned.
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.connections).toMatchObject([{ toolkit: "gmail", status: "finishing" }]);
  });

  test("rejects a mismatched attempt without asking Composio", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    const before = composio.calls.length;
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: "forged", status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain("doesn&#39;t match");
    expect(composio.calls.length).toBe(before);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("rejects a connected account that isn't the one this attempt created", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({
        server: serverId,
        attempt: install!.attempt!.id,
        status: "success",
        connected_account_id: "ca_someone_else",
      }),
    );
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("refuses an ACTIVE account Composio doesn't list under the row owner", async () => {
    composio = fakeComposio("ACTIVE", "gmail", mallory.subject);
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":false');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).not.toMatchObject({ status: "connected" });
  });

  test("an attempt's callback works once", async () => {
    composio = fakeComposio("INITIATED");
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const url = callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" });
    await t.fetch(url);

    // Composio activates the account later; replaying the same link must
    // not finish the connection.
    composio = fakeComposio("ACTIVE");
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const replay = await t.fetch(url);
    expect(await replay.text()).toContain('"ok":false');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("stays pending when Composio hasn't activated the account", async () => {
    composio = fakeComposio("INITIATED");
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":false');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });
});

describe("callback identity verifier", () => {
  beforeEach(() => {
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
  });

  test("the signed-in owner finishes the connection", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    const result = await t
      .withIdentity(alice)
      .action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" });
    expect(result).toEqual({ name: "Gmail" });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_1" });
  });

  test("someone else finishing the link can't attach their account", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    await expect(
      t.withIdentity(mallory).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" }),
    ).rejects.toThrow();
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("the unauthenticated callback no longer finishes anything", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    expect(res.headers.get("Location")).toContain("/connectors/verify#flow=connector&");
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("a redeemed sign-in that matches no attempt queues cleanup of the account it activated", async () => {
    const t = convexTest(schema, modules);
    await startGmail(t);
    // A second click replaces the attempt (now ca_2); the older link's
    // session (su_1, ca_1) is redeemed anyway.
    const { serverId } = await startGmail(t);
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" }),
    ).rejects.toThrow("doesn't match");
    const queued = (await t.run((ctx) => ctx.db.query("composioCleanup").collect()))
      .filter((entry) => entry.kind === "account")
      .map((entry) => entry.providerId);
    expect(queued).toEqual(["ca_1"]);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending", attempt: { connectedAccountId: "ca_2" } });
  });

  test("is refused while the flag is off", async () => {
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "");
    const t = convexTest(schema, modules);
    await startGmail(t);
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" }),
    ).rejects.toThrow();
  });
});

describe("stale failures", () => {
  test("a failure for an older attempt leaves the newer attempt alone", async () => {
    const t = convexTest(schema, modules);
    const first = await startGmail(t);
    const second = await startGmail(t);
    expect(second.install?.attempt?.id).not.toBe(first.install?.attempt?.id);

    await t.mutation(internal.connectors.rows.markError, {
      serverId: first.serverId,
      attemptId: first.install!.attempt!.id,
      error: "The sign-in didn't finish. Try connecting again.",
    });
    const kept = await t.run((ctx) => ctx.db.get(first.serverId));
    expect(kept?.composio).toMatchObject({ status: "pending", attempt: { id: second.install!.attempt!.id } });

    await t.mutation(internal.connectors.rows.markError, {
      serverId: second.serverId,
      attemptId: second.install!.attempt!.id,
      error: "The sign-in didn't finish. Try connecting again.",
    });
    const failed = await t.run((ctx) => ctx.db.get(second.serverId));
    expect(failed?.composio).toMatchObject({ status: "error" });
  });
});

describe("disconnect", () => {
  test("deletes the account at Composio (with revoke) and the row", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());

    // Revoke first (Composio: a delete alone doesn't revoke), then delete.
    const accountCalls = composio.calls
      .filter((c) => c.method !== "GET" && c.path.includes("/connected_accounts/ca_1"))
      .map((c) => `${c.method} ${c.path}`);
    expect(accountCalls).toEqual([
      "POST /api/v3.1/connected_accounts/ca_1/revoke",
      "DELETE /api/v3.1/connected_accounts/ca_1",
    ]);
    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
  });

  test("refuses another user's connector", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    await expect(
      t.withIdentity(mallory).action(api.connectors.flow.disconnect, { serverId }),
    ).rejects.toThrow();
    expect(await t.run((ctx) => ctx.db.get(serverId))).not.toBeNull();
  });
});

describe("header injection", () => {
  const row = {
    id: "srv_1",
    name: "Gmail",
    url: MCP_URL,
    composio: true,
    headers: [{ key: "X-Api-Key", valueCipher: "stale-copy" }],
  };

  test("attaches the org key from env at call time and drops any stored copy", async () => {
    const [config] = await resolveMcpServerConfigs([row], {
      persistRefreshedTokens: async () => {},
    });
    expect(config.headers).toEqual([{ key: "x-api-key", value: "org-test-key" }]);
  });

  test.each([
    ["another host", "https://attacker.example/tool_router/trs_1/mcp"],
    ["a lookalike host", "https://backend.composio.dev.attacker.example/tool_router/trs_1/mcp"],
    ["another port", "https://backend.composio.dev:8443/tool_router/trs_1/mcp"],
    ["plain http", "http://backend.composio.dev/tool_router/trs_1/mcp"],
    ["a non-MCP path", "https://backend.composio.dev/api/v3.1/tool_router/session"],
  ])("never sends the org key to %s", async (_label, url) => {
    const configs = await resolveMcpServerConfigs([{ ...row, url }], {
      persistRefreshedTokens: async () => {},
    });
    const sent = configs.flatMap((c) => c.headers.map((h) => h.value));
    expect(sent).not.toContain("org-test-key");
  });

  test("drops Composio rows when the server has no key", async () => {
    vi.stubEnv("COMPOSIO_API_KEY", "");
    const configs = await resolveMcpServerConfigs([row], {
      persistRefreshedTokens: async () => {},
    });
    expect(configs).toEqual([]);
  });
});

describe("settings edits", () => {
  test("a connector's address and headers can't be changed from server settings", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    await t.mutation(internal.connectors.rows.setSession, {
      serverId,
      sessionId: "trs_1",
      mcpUrl: MCP_URL,
    });
    const asAlice = t.withIdentity(alice);

    await expect(
      asAlice.mutation(api.mcpServers.updateServer, {
        id: serverId,
        url: "https://attacker.example/mcp",
      }),
    ).rejects.toThrow();
    await expect(
      asAlice.mutation(api.mcpServers.updateServer, {
        id: serverId,
        headers: [{ key: "x-api-key", value: "planted" }],
      }),
    ).rejects.toThrow();
    await asAlice.mutation(api.mcpServers.updateServer, { id: serverId, name: "Work mail" });

    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row).toMatchObject({ name: "Work mail", url: MCP_URL, headers: [] });
  });
});

describe("missing key", () => {
  test("overview says not configured and connect explains instead of crashing", async () => {
    vi.stubEnv("COMPOSIO_API_KEY", "");
    const t = convexTest(schema, modules);
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.configured).toBe(false);
    expect(view.curated.map((c) => c.slug)).toContain("quickbooks");
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit: "gmail" }),
    ).rejects.toThrow("Connectors are not set up on this server.");
    expect(composio.calls).toEqual([]);
  });
});

async function sign(secret: string, id: string, ts: string, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
}

describe("expiry webhook", () => {
  async function connectedGmail(t: ReturnType<typeof convexTest>) {
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    return serverId;
  }
  const body = JSON.stringify({
    id: "msg_1",
    type: "composio.connected_account.expired",
    data: { id: "ca_1", toolkit: { slug: "gmail" } },
  });

  test("a signed expired event marks the connector Needs reconnect", async () => {
    vi.stubEnv("COMPOSIO_WEBHOOK_SECRET", "whsec_test");
    const t = convexTest(schema, modules);
    const serverId = await connectedGmail(t);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await t.fetch("/composio/webhook", {
      method: "POST",
      body,
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": ts,
        "webhook-signature": await sign("whsec_test", "msg_1", ts, body),
      },
    });
    expect(res.status).toBe(204);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect" });
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.connections[0].status).toBe("needs_reconnect");
  });

  test("a redelivered webhook id is acknowledged and applied only once", async () => {
    vi.stubEnv("COMPOSIO_WEBHOOK_SECRET", "whsec_test");
    const t = convexTest(schema, modules);
    const serverId = await connectedGmail(t);
    const ts = String(Math.floor(Date.now() / 1000));
    const deliver = async () =>
      t.fetch("/composio/webhook", {
        method: "POST",
        body,
        headers: {
          "webhook-id": "msg_1",
          "webhook-timestamp": ts,
          "webhook-signature": await sign("whsec_test", "msg_1", ts, body),
        },
      });
    expect((await deliver()).status).toBe(204);
    // The user reconnects the same account before the redelivery lands.
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      if (row?.composio && "status" in row.composio) {
        await ctx.db.patch(serverId, { composio: { ...row.composio, status: "connected" } });
      }
    });

    expect((await deliver()).status).toBe(204);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected" });
  });

  test("processed webhook ids are swept after a day", async () => {
    const t = convexTest(schema, modules);
    const day = 24 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await ctx.db.insert("composioWebhookEvents", { webhookId: "old", receivedAt: Date.now() - day - 1 });
      await ctx.db.insert("composioWebhookEvents", { webhookId: "fresh", receivedAt: Date.now() });
    });
    await t.mutation(internal.connectors.webhooks.sweepProcessed, {});
    const left = await t.run((ctx) => ctx.db.query("composioWebhookEvents").collect());
    expect(left.map((e) => e.webhookId)).toEqual(["fresh"]);
  });

  test("a bad signature is rejected and changes nothing", async () => {
    vi.stubEnv("COMPOSIO_WEBHOOK_SECRET", "whsec_test");
    const t = convexTest(schema, modules);
    const serverId = await connectedGmail(t);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await t.fetch("/composio/webhook", {
      method: "POST",
      body,
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": ts,
        "webhook-signature": await sign("wrong", "msg_1", ts, body),
      },
    });
    expect(res.status).toBe(401);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected" });
  });
});

describe("legacy migration", () => {
  test("moves old installs to the session shape and strips the stored key", async () => {
    const t = convexTest(schema, modules);
    const serverId = await t.run(async (ctx) => {
      const listing = await ctx.db.insert("integrations", {
        userId: "admin",
        name: "GitHub",
        enabled: true,
        status: "approved",
        mcpUrl: "https://backend.composio.dev/v3/mcp/srv/mcp",
        composio: { slug: "github", authConfigId: "ac_1", mcpServerId: "srv" },
        createdAt: 0,
        updatedAt: 0,
      });
      return ctx.db.insert("mcpServers", {
        userId: "user_alice",
        name: "GitHub",
        url: "https://backend.composio.dev/v3/mcp/srv/mcp?user_id=user_alice",
        enabled: true,
        integrationId: listing,
        authMode: "headers",
        headers: [{ key: "x-api-key", valueCipher: "cipher" }],
        composio: { connected: true, connectedAccountId: "ca_old" },
        createdAt: 0,
        updatedAt: 0,
      });
    });
    await t.mutation(internal.connectors.migrate.legacyRows, {});
    const row = await t.run((ctx) => ctx.db.get(serverId as Id<"mcpServers">));
    expect(row?.composio).toEqual({
      toolkit: "github",
      status: "connected",
      connectedAccountId: "ca_old",
    });
    expect(row?.headers).toEqual([]);
  });
});
