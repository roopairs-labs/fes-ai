/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* The Composio connect flow writes in several steps: the connector row, the
   session, the attempt, and finally "connected" (on the callback, or right
   away for a no-auth toolkit). Each of those writes re-reads the seat in its
   own transaction, so a member removed at any point during OAuth or connect
   ends up with no session and no live connection. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ALICE = { subject: "alice", issuer: ISSUER, tokenIdentifier: `${ISSUER}|alice` };
const SITE = "https://fes-test.convex.site";
const MCP_URL = "https://backend.composio.dev/tool_router/trs_1/mcp";

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function seat(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "alice",
      createdAt: now,
      kind: "company",
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId: "alice",
      email: "alice@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

const removeSeat = (t: T, id: Id<"memberships">) =>
  t.run((ctx) => ctx.db.patch(id, { status: "removed", updatedAt: Date.now() }));

/** A fake Composio REST API. `onSession` runs as the session is created. */
function fakeComposio(onSession: () => Promise<void> = async () => {}) {
  const calls: { method: string; path: string }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const path = url.pathname.replace("/api/v3.1", "");
      calls.push({ method, path });
      if (method === "POST" && path === "/tool_router/session") {
        await onSession();
        return json({ session_id: "trs_1", mcp: { type: "http", url: MCP_URL } });
      }
      if (method === "POST" && path === "/tool_router/session/trs_1/link") {
        return json({
          link_token: "ln_1",
          redirect_url: "https://connect.composio.dev/link/ln_1",
          connected_account_id: "ca_1",
        });
      }
      if (method === "POST" && path === "/connected_accounts/complete_auth") {
        return json({ connected_account_id: "ca_1", toolkit_slug: "gmail" });
      }
      if (method === "GET" && path === "/connected_accounts") {
        const id = url.searchParams.get("connected_account_ids");
        return json({
          items: id
            ? [{ id, status: "ACTIVE", user_id: "alice", is_disabled: false, toolkit: { slug: "gmail" } }]
            : [],
        });
      }
      if (method === "GET" && path.startsWith("/connected_accounts/")) {
        return json({ id: path.split("/").pop(), status: "ACTIVE", toolkit: { slug: "gmail" } });
      }
      if (method === "DELETE" && path.startsWith("/connected_accounts/")) {
        return json({ success: true });
      }
      if (method === "GET" && path.startsWith("/toolkits")) return json({ items: [] });
      return json({ error: { message: "not faked" } }, 404);
    }),
  );
  return calls;
}

/** Provider accounts on the durable cleanup queue, in order. */
async function cleanups(t: T): Promise<string[]> {
  const entries = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
  return entries.filter((entry) => entry.kind === "account").map((entry) => entry.providerId);
}

/** Commit ca_0 on the row with its session pinned to it, then start a
 *  reconnect (setAttempt records ca_0 as the attempt's baseline; the fake
 *  link mints ca_1). */
async function commitThenReconnect(t: T, serverId: Id<"mcpServers">) {
  await t.run(async (ctx) => {
    const row = await ctx.db.get(serverId);
    const { attempt: _old, ...rest } = row!.composio as Record<string, unknown>;
    await ctx.db.patch(serverId, {
      url: MCP_URL,
      composio: {
        ...rest,
        status: "connected",
        connectedAccountId: "ca_0",
        sessionId: "trs_1",
        pinnedAccountId: "ca_0",
      } as never,
    });
  });
  await t.withIdentity(ALICE).action(api.connectors.flow.reconnect, { serverId });
}

/** Run `effect` once, right after the first request whose path ends with `suffix`. */
function after(suffix: string, effect: () => Promise<void>) {
  const base = globalThis.fetch;
  let fired = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await base(input, init);
      if (!fired && new URL(String(input)).pathname.endsWith(suffix)) {
        fired = true;
        await effect();
      }
      return res;
    }),
  );
}

async function connectorRows(t: T) {
  return await t.run((ctx) => ctx.db.query("mcpServers").collect());
}

function callbackUrl(params: Record<string, string>) {
  return `/composio/oauth/callback?${new URLSearchParams(params)}`;
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code ? String(data.code) : `UNCODED: ${(error as Error).message}`;
  }
  return undefined;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Composio connect and the seat", () => {
  test("a seated member connects end to end", async () => {
    const t = setup();
    await seat(t);
    fakeComposio();
    const { serverId, redirectUrl } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    expect(redirectUrl).toBe("https://connect.composio.dev/link/ln_1");
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_1" });
  });

  test("removed before start: no Composio call, no row, no session", async () => {
    const t = setup();
    const seatId = await seat(t);
    await removeSeat(t, seatId);
    const calls = fakeComposio();
    expect(
      await code(t.withIdentity(ALICE).action(api.connectors.flow.connect, { toolkit: "gmail" })),
    ).toBe("NOT_A_MEMBER");
    expect(calls).toEqual([]);
    expect(await connectorRows(t)).toEqual([]);
  });

  test("the row write itself refuses a removed member", async () => {
    const t = setup();
    const seatId = await seat(t);
    await removeSeat(t, seatId);
    expect(
      await code(
        t.mutation(internal.connectors.rows.ensureConnectorRow, {
          userId: "alice",
          toolkit: "gmail",
          name: "Gmail",
        }),
      ),
    ).toBe("NOT_A_MEMBER");
    expect(await connectorRows(t)).toEqual([]);
  });

  test("removed while the session is being created: no session stored, no link minted", async () => {
    const t = setup();
    const seatId = await seat(t);
    const calls = fakeComposio(() => removeSeat(t, seatId));
    expect(
      await code(t.withIdentity(ALICE).action(api.connectors.flow.connect, { toolkit: "gmail" })),
    ).toBe("NOT_A_MEMBER");
    expect(calls.some((c) => c.path.endsWith("/link"))).toBe(false);
    const [row] = await connectorRows(t);
    expect((row?.composio as { sessionId?: string } | undefined)?.sessionId).toBeUndefined();
    expect((row?.composio as { linkSessionId?: string } | undefined)?.linkSessionId).toBeUndefined();
    expect(row?.url).not.toBe(MCP_URL);
    // The session Composio already made is queued for deletion, not leaked.
    const queued = await t.run((ctx) => ctx.db.query("composioCleanup").collect());
    expect(queued).toMatchObject([{ kind: "session", providerId: "trs_1", userId: "alice" }]);
  });

  test("removed between createSession and markConnected: the callback connects nothing", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const seatId = await seat(t);
    const calls = fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
    await removeSeat(t, seatId);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).not.toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).not.toMatchObject({ status: "connected" });
    expect((row?.composio as { connectedAccountId?: string }).connectedAccountId).toBeUndefined();
    // The unauthenticated callback makes no provider call itself, and asks
    // Composio nothing once the seat has ended. Cleanup is scheduled instead.
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(calls.some((c) => c.path.startsWith("/connected_accounts"))).toBe(false);
    expect(await cleanups(t)).toEqual(["ca_1"]);
    // The attempt is dead: spent atomically, so a replay can't use it later.
    const attemptAfter = (row?.composio as { attempt?: { usedAt?: number } }).attempt;
    expect(attemptAfter?.usedAt).toBeDefined();
    await t.run((ctx) => ctx.db.patch(seatId, { status: "active", updatedAt: Date.now() }));
    const replay = await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await replay.text()).not.toContain('"ok":true');
    const afterReplay = await t.run((ctx) => ctx.db.get(serverId));
    expect(afterReplay?.composio).not.toMatchObject({ status: "connected" });
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
      "/connected_accounts/ca_1",
    ]);
  });

  test("a denied callback schedules one cleanup for the attempt's account, never the committed one, and a replay schedules none", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      const seatId = await seat(t);
      const calls = fakeComposio();
      const { serverId } = await t
        .withIdentity(ALICE)
        .action(api.connectors.flow.connect, { toolkit: "gmail" });
      // A reconnect: the row already runs on ca_0; this attempt minted ca_1.
      await commitThenReconnect(t, serverId);
      const pending = await t.run((ctx) => ctx.db.get(serverId));
      const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
      await removeSeat(t, seatId);
      const res = await t.fetch(
        callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
      );
      expect(await res.text()).not.toContain('"ok":true');
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
      expect(await cleanups(t)).toEqual(["ca_1"]);

      await t.run((ctx) => ctx.db.patch(seatId, { status: "active", updatedAt: Date.now() }));
      await t.fetch(
        callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
      );
      expect(await cleanups(t)).toEqual(["ca_1"]);

      await t.finishAllScheduledFunctions(() => vi.runAllTimers());
      const deletes = calls.filter((c) => c.method === "DELETE").map((c) => c.path);
      expect(deletes).toEqual(["/connected_accounts/ca_1"]);
      const row = await t.run((ctx) => ctx.db.get(serverId));
      // The committed account is kept, and the row fails closed until a reconnect.
      expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("no cleanup is scheduled when the attempt's account is the committed one", async () => {
    const t = setup();
    const seatId = await seat(t);
    fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      await ctx.db.patch(serverId, { composio: { ...row!.composio!, connectedAccountId: "ca_1" } });
    });
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
    await removeSeat(t, seatId);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await cleanups(t)).toEqual([]);
  });

  test("a callback gone stale mid-flight schedules one cleanup for the spent attempt's account", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    await seat(t);
    // The user disconnects while Composio is being asked about the account.
    let serverIdRef: Id<"mcpServers"> | null = null;
    const calls = fakeComposio();
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await base(input, init);
        if (serverIdRef && new URL(String(input)).pathname.endsWith("/connected_accounts")) {
          const id = serverIdRef;
          serverIdRef = null;
          await t.run((ctx) => ctx.db.delete(id));
        }
        return res;
      }),
    );
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
    serverIdRef = serverId;
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).not.toContain('"ok":true');
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(await cleanups(t)).toEqual(["ca_1"]);
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual([
      "/connected_accounts/ca_1",
    ]);
  });

  test("markConnected reports a stale attempt instead of success", async () => {
    const t = setup();
    await seat(t);
    fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    expect(
      await t.mutation(internal.connectors.rows.markConnected, {
        serverId,
        attemptId: "not-the-current-attempt",
        connectedAccountId: "ca_9",
      }),
    ).toEqual({ status: "stale" });
    await t.run((ctx) => ctx.db.delete(serverId));
    expect(await t.mutation(internal.connectors.rows.markConnected, { serverId })).toEqual({
      status: "stale",
    });
  });

  test("markConnected reports success with what it replaced", async () => {
    const t = setup();
    await seat(t);
    fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
    expect(
      await t.mutation(internal.connectors.rows.markConnected, {
        serverId,
        attemptId: attempt.id,
        connectedAccountId: "ca_1",
      }),
    ).toEqual({ status: "connected", replaced: null });
  });

  test("markConnected itself refuses a removed member", async () => {
    const t = setup();
    const seatId = await seat(t);
    fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    await removeSeat(t, seatId);
    expect(await t.mutation(internal.connectors.rows.markConnected, { serverId })).toEqual({
      status: "access-ended",
    });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });
});

describe("a refused reconnect fails closed", () => {
  /** A connected row on ca_0 with a reconnect attempt that minted ca_1. */
  async function reconnecting(t: T) {
    const seatId = await seat(t);
    const calls = fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    await commitThenReconnect(t, serverId);
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string } }).attempt!;
    return { seatId, calls, serverId, attemptId: attempt.id };
  }
  const usable = async (t: T) =>
    (await t.query(internal.artifactData.userServers, { userId: "alice" })).map((s) => s.name);

  test("a refused reconnect (ended access) marks the row needs-reconnect in the same write", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, serverId, attemptId } = await reconnecting(t);
    await removeSeat(t, seatId);
    await t.fetch(callbackUrl({ server: serverId, attempt: attemptId, status: "success", connected_account_id: "ca_1" }));
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
    expect((row?.composio as { attempt?: { usedAt?: number } }).attempt?.usedAt).toBeDefined();
    expect(row?.authExpiredAt).toBeDefined();
  });

  test("a refused reconnect (stale after the spend) marks the row needs-reconnect", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { serverId, attemptId } = await reconnecting(t);
    // A newer reconnect replaces the attempt while Composio is being asked.
    const base = globalThis.fetch;
    let replaced = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await base(input, init);
        if (!replaced && new URL(String(input)).pathname.endsWith("/connected_accounts")) {
          replaced = true;
          await t.run(async (ctx) => {
            const row = await ctx.db.get(serverId);
            await ctx.db.patch(serverId, {
              composio: {
                ...row!.composio!,
                attempt: { id: "att_newer", connectedAccountId: "ca_2", startedAt: Date.now() },
              },
            });
          });
        }
        return res;
      }),
    );
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attemptId, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).not.toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
    expect(await cleanups(t)).toEqual(["ca_1"]);
  });

  test("a re-seated user can't use the connector until they reconnect, and a fresh connect works", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, calls, serverId, attemptId } = await reconnecting(t);
    expect(await usable(t)).toEqual(["Gmail"]);
    await removeSeat(t, seatId);
    await t.fetch(callbackUrl({ server: serverId, attempt: attemptId, status: "success", connected_account_id: "ca_1" }));
    await t.run((ctx) => ctx.db.patch(seatId, { status: "active", updatedAt: Date.now() }));
    // Back on a seat, the connector stays out of chat and bindings.
    expect(await usable(t)).toEqual([]);

    // An explicit reconnect picks the account on purpose.
    await t.withIdentity(ALICE).action(api.connectors.flow.reconnect, { serverId });
    const again = await t.run((ctx) => ctx.db.get(serverId));
    const fresh = (again?.composio as { attempt?: { id: string } }).attempt!;
    expect(fresh.id).not.toBe(attemptId);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: fresh.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_1" });
    expect(row?.authExpiredAt).toBeUndefined();
    // Not usable until its session is pinned to ca_1 (flow.pinSession).
    expect(await usable(t)).toEqual([]);

    // The queued pin runs; the queued cleanup for ca_1 finds it committed
    // and keeps it.
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(await usable(t)).toEqual(["Gmail"]);
    const deletes = calls.filter((c) => c.method === "DELETE").map((c) => c.path);
    expect(deletes).not.toContain("/connected_accounts/ca_1");
  });
});

describe("baselines and access ending at markConnected", () => {
  async function reconnectingRow(t: T) {
    const seatId = await seat(t);
    const calls = fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    await commitThenReconnect(t, serverId);
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string; baselineAccountId?: string } })
      .attempt!;
    return { seatId, calls, serverId, attempt };
  }
  type Attempt = { usedAt?: number; cleanupQueuedAt?: number };

  test("the attempt records the committed account as its baseline", async () => {
    const t = setup();
    const { attempt } = await reconnectingRow(t);
    expect(attempt.baselineAccountId).toBe("ca_0");
  });

  test("an older spent callback that finishes after a newer reconnect committed leaves the row connected", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { serverId, attempt } = await reconnectingRow(t);
    // While the old callback asks Composio about ca_1, a newer reconnect
    // starts and commits ca_2.
    after("/connected_accounts", async () => {
      await t.run(async (ctx) => {
        const row = await ctx.db.get(serverId);
        await ctx.db.patch(serverId, {
          composio: {
            ...row!.composio!,
            attempt: { id: "att_newer", connectedAccountId: "ca_2", startedAt: Date.now(), baselineAccountId: "ca_0" },
          } as never,
        });
      });
      await t.mutation(internal.connectors.rows.markConnected, {
        serverId,
        attemptId: "att_newer",
        connectedAccountId: "ca_2",
      });
    });
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).not.toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_2" });
    expect(row?.authExpiredAt).toBeUndefined();
  });

  test("markConnected for a removed member closes the row and queues cleanup in its own write", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, serverId, attempt } = await reconnectingRow(t);
    await removeSeat(t, seatId);
    expect(
      await t.mutation(internal.connectors.rows.markConnected, {
        serverId,
        attemptId: attempt.id,
        connectedAccountId: "ca_1",
      }),
    ).toEqual({ status: "access-ended" });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
    const spent = (row?.composio as { attempt?: Attempt }).attempt!;
    expect(spent.usedAt).toBeDefined();
    expect(spent.cleanupQueuedAt).toBeDefined();
    expect(await cleanups(t)).toEqual(["ca_1"]);
  });

  test("callback route: access ending at markConnected is refused, closes the row, queues one cleanup", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, serverId, attempt } = await reconnectingRow(t);
    after("/connected_accounts", () => removeSeat(t, seatId).then(() => undefined));
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain("access has ended");
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
    expect(await cleanups(t)).toEqual(["ca_1"]);
  });

  test("verifier route: access ending at markConnected is refused, closes the row, queues one cleanup", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, serverId } = await reconnectingRow(t);
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
    after("/connected_accounts/complete_auth", () => removeSeat(t, seatId).then(() => undefined));
    await expect(
      t.withIdentity(ALICE).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" }),
    ).rejects.toThrow();
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
    expect(await cleanups(t)).toEqual(["ca_1"]);
  });

  test("verifier route: a member removed before the redeem is never redeemed at Composio", async () => {
    const t = setup();
    const { seatId, calls, serverId } = await reconnectingRow(t);
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
    // The default access mode doesn't stop a removed member at the action's
    // entry, so only the check right before the redeem can.
    await removeSeat(t, seatId);
    await expect(
      t.withIdentity(ALICE).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" }),
    ).rejects.toThrow();
    expect(calls.some((c) => c.path.endsWith("/complete_auth"))).toBe(false);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_0" });
  });

  test("a pin queued for a member removed before it runs creates and records nothing", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, calls, serverId, attempt } = await reconnectingRow(t);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attempt.id, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":true');
    const sessionsBefore = calls.filter((c) => c.method === "POST" && c.path === "/tool_router/session").length;
    await removeSeat(t, seatId);
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_1" });
    expect((row?.composio as { pinnedAccountId?: string }).pinnedAccountId).toBeUndefined();
    expect(await t.query(internal.artifactData.userServers, { userId: "alice" })).toEqual([]);
    expect(calls.filter((c) => c.method === "POST" && c.path === "/tool_router/session").length).toBe(sessionsBefore);
  });
});

describe("attempts started before baselines existed", () => {
  /** A connected row on ca_0 whose current attempt (ca_1) has no baseline,
   *  as one created before the deploy would. */
  async function legacyAttempt(t: T) {
    const seatId = await seat(t);
    fakeComposio();
    const { serverId } = await t
      .withIdentity(ALICE)
      .action(api.connectors.flow.connect, { toolkit: "gmail" });
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      await ctx.db.patch(serverId, {
        composio: { ...row!.composio!, status: "connected", connectedAccountId: "ca_0" },
      });
    });
    const pending = await t.run((ctx) => ctx.db.get(serverId));
    const attempt = (pending?.composio as { attempt?: { id: string; baselineAccountId?: string } })
      .attempt!;
    expect(attempt.baselineAccountId).toBeUndefined();
    return { seatId, serverId, attemptId: attempt.id };
  }

  test("a refused legacy attempt that is still current closes the row", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, serverId, attemptId } = await legacyAttempt(t);
    await removeSeat(t, seatId);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attemptId, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).not.toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
  });

  test("a legacy attempt refused at markConnected while still current closes the row", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { seatId, serverId, attemptId } = await legacyAttempt(t);
    await removeSeat(t, seatId);
    expect(
      await t.mutation(internal.connectors.rows.markConnected, {
        serverId,
        attemptId,
        connectedAccountId: "ca_1",
      }),
    ).toEqual({ status: "access-ended" });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect", connectedAccountId: "ca_0" });
  });

  test("a superseded legacy attempt leaves the row alone", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const t = setup();
    const { serverId, attemptId } = await legacyAttempt(t);
    // A newer attempt replaces it while the old callback asks Composio.
    after("/connected_accounts", async () => {
      await t.run(async (ctx) => {
        const row = await ctx.db.get(serverId);
        await ctx.db.patch(serverId, {
          composio: {
            ...row!.composio!,
            attempt: { id: "att_newer", connectedAccountId: "ca_2", startedAt: Date.now() },
          },
        });
      });
    });
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: attemptId, status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).not.toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_0" });
    expect(row?.authExpiredAt).toBeUndefined();
  });
});

describe("the orphaned-account cleanup (durable queue)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A Composio fake whose DELETE answers come from `deletes`, in order. */
  function fakeDeletes(deletes: number[]) {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if ((init?.method ?? "GET") === "DELETE") {
          sent.push(url.pathname.replace("/api/v3.1", ""));
          const status = deletes.shift() ?? 200;
          return new Response(JSON.stringify(status < 300 ? { success: true } : { error: { message: "no" } }), {
            status,
          });
        }
        return new Response("{}", { status: 404 });
      }),
    );
    return sent;
  }
  const entries = (t: T) => t.run((ctx) => ctx.db.query("composioCleanup").collect());
  /** Queue ca_1 the way a refused sign-in does, then let the queue run. */
  async function queueAndRun(t: T) {
    await t.mutation(internal.connectors.rows.queueProviderCleanup, {
      userId: "alice",
      items: [{ kind: "account", providerId: "ca_1" }],
    });
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  }

  async function connectorWith(t: T, composio: Record<string, unknown>) {
    await t.run((ctx) =>
      ctx.db.insert("mcpServers", {
        userId: "alice",
        name: "Gmail",
        url: MCP_URL,
        enabled: true,
        authMode: "headers",
        headers: [],
        composio: { toolkit: "gmail", status: "connected", sessionId: "trs_1", ...composio },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never),
    );
  }

  test("skips an account that has since become committed on a row", async () => {
    const t = setup();
    await connectorWith(t, { connectedAccountId: "ca_1" });
    const sent = fakeDeletes([]);
    await queueAndRun(t);
    expect(sent).toEqual([]);
    expect(await entries(t)).toEqual([]);
  });

  test("skips an account a live, unspent attempt still points at", async () => {
    const t = setup();
    await connectorWith(t, {
      status: "pending",
      attempt: { id: "att_2", connectedAccountId: "ca_1", startedAt: Date.now() },
    });
    const sent = fakeDeletes([]);
    await queueAndRun(t);
    expect(sent).toEqual([]);
  });

  test("retries after a 5xx from the queue, then stops when the delete succeeds", async () => {
    const t = setup();
    const sent = fakeDeletes([503, 200]);
    await queueAndRun(t);
    expect(sent).toEqual(["/connected_accounts/ca_1", "/connected_accounts/ca_1"]);
    expect(await entries(t)).toEqual([]);
  });

  test("stops on a 404: the account is already gone", async () => {
    const t = setup();
    const sent = fakeDeletes([404]);
    await queueAndRun(t);
    expect(sent).toEqual(["/connected_accounts/ca_1"]);
    expect(await entries(t)).toEqual([]);
  });

  test("a delete that outlasts the retries stays on record instead of vanishing", async () => {
    const t = setup();
    const sent = fakeDeletes([500, 500, 500, 500, 500]);
    await queueAndRun(t);
    expect(sent).toHaveLength(4);
    const [entry] = await entries(t);
    expect(entry).toMatchObject({ providerId: "ca_1", attempts: 4, failedAt: expect.any(Number) });
  });

  test("a run the old code scheduled lands on the durable queue", async () => {
    const t = setup();
    const sent = fakeDeletes([200]);
    await t.action(internal.connectors.flow.deleteOrphanedAccount, {
      connectedAccountId: "ca_1",
      userId: "alice",
      retry: 2,
    });
    expect((await entries(t)).map((e) => e.providerId)).toEqual(["ca_1"]);
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(sent).toEqual(["/connected_accounts/ca_1"]);
    expect(await entries(t)).toEqual([]);
  });
});
