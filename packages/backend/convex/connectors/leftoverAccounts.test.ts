/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

// Every sign-in makes an account at Composio. Once we stop using one, it is
// deleted there, so nothing someone approved stays behind out of reach of
// Disconnect. `fetch` is a fake Composio that remembers its accounts.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };

/** The accounts Composio holds: id -> status. */
let held: Map<string, string>;
let links: number;
let sessions: number;
/** Composio fails when asked about an account. */
let down: boolean;
/** Composio hands out this account for every link. */
let sameAccount: string | null;

function fakeComposio(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = new URL(String(input));
  const path = url.pathname.replace("/api/v3.1", "");
  const method = init?.method ?? "GET";
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (path === "/tool_router/session") {
    sessions += 1;
    return json({
      session_id: `trs_${sessions}`,
      mcp: { url: `https://backend.composio.dev/tool_router/trs_${sessions}/mcp` },
    });
  }
  if (path.endsWith("/link")) {
    links += 1;
    const id = sameAccount ?? `ca_${links}`;
    held.set(id, "INITIATED");
    return json({ redirect_url: `https://connect.composio.dev/link/ln_${links}`, connected_account_id: id });
  }
  if (path.startsWith("/tool_router/session/")) return json({ success: true });
  if (!path.startsWith("/connected_accounts")) return json({ items: [] });

  if (method === "GET" && down) return json({ error: { message: "upstream connect error" } }, 503);
  if (path === "/connected_accounts/complete_auth") {
    const id = (JSON.parse(String(init!.body)) as { session_uri: string }).session_uri;
    held.set(id, "ACTIVE");
    return json({ connected_account_id: id, toolkit_slug: "gmail" });
  }
  const id = url.searchParams.get("connected_account_ids") ?? path.split("/")[2]!;
  const status = held.get(id);
  if (method === "DELETE") return held.delete(id) ? json({ success: true }) : json({}, 404);
  if (path === "/connected_accounts") {
    return json({ items: status === "ACTIVE" ? [{ id, status, is_disabled: false }] : [] });
  }
  return status ? json({ id, status, toolkit: { slug: "gmail" } }) : json({}, 404);
}

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

const MINUTE = 60_000;
const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.runAllTimers());
/** The ten-minute clean-up job runs, and then everything it started. */
async function cleanUp(t: T) {
  await t.mutation(internal.connectors.rows.sweepCleanup, {});
  await settle(t);
}
const install = async (t: T, serverId: Id<"mcpServers">) =>
  (await t.run((ctx) => ctx.db.get(serverId)))!.composio as {
    status: string;
    connectedAccountId?: string;
    attempt?: { id: string; connectedAccountId: string };
  };

/** Presses Connect: a new sign-in window opens. */
async function pressConnect(t: T) {
  const { serverId } = await t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit: "gmail" });
  const attempt = (await install(t, serverId)).attempt!;
  return { serverId, attempt: attempt.id, account: attempt.connectedAccountId };
}

/** The person signs in, and Composio sends the window back to us. */
async function finish(t: T, signIn: Awaited<ReturnType<typeof pressConnect>>, status = "ACTIVE") {
  held.set(signIn.account, status);
  const query = new URLSearchParams({
    server: signIn.serverId,
    attempt: signIn.attempt,
    connected_account_id: signIn.account,
  });
  return await (await t.fetch(`/composio/oauth/callback?${query}`)).text();
}

beforeEach(() => {
  held = new Map();
  links = 0;
  sessions = 0;
  down = false;
  sameAccount = null;
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("CONVEX_SITE_URL", "https://fes-test.convex.site");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => fakeComposio(input, init)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("an approved account isn't left behind when we couldn't finish and the person starts again", async () => {
  const t = setup();
  const first = await pressConnect(t);
  down = true;
  expect(await finish(t, first)).toContain('"ok":false');
  down = false;

  const second = await pressConnect(t);
  expect(await finish(t, second)).toContain('"ok":true');
  await settle(t);

  expect([...held.keys()]).toEqual([second.account]);
  expect(await install(t, second.serverId)).toMatchObject({ status: "connected", connectedAccountId: second.account });
});

test("an older sign-in window can't leave an account behind after a newer one opened", async () => {
  const t = setup();
  const older = await pressConnect(t);
  const newer = await pressConnect(t);
  expect(await finish(t, older)).toContain('"ok":false');
  await settle(t);
  expect([...held.keys()]).toEqual([newer.account]);
});

test("with the callback verifier on, an older window finished late leaves no account behind", async () => {
  vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "true");
  const t = setup();
  const older = await pressConnect(t);
  const newer = await pressConnect(t);
  await settle(t);
  // The verifier's return address carries a session; here it is the account's id.
  const late = t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: older.account });
  await expect(late).rejects.toThrow("doesn't match");
  await settle(t);
  expect([...held.keys()]).toEqual([newer.account]);
});

test("a sign-in Composio reports as failed leaves no account behind", async () => {
  const t = setup();
  const signIn = await pressConnect(t);
  expect(await finish(t, signIn, "FAILED")).toContain('"ok":false');
  await settle(t);
  expect(await install(t, signIn.serverId)).toMatchObject({ status: "error" });
  expect([...held.keys()]).toEqual([]);
});

test("starting a reconnect over never touches the account in use", async () => {
  const t = setup();
  const live = await pressConnect(t);
  await finish(t, live);
  await settle(t);

  await pressConnect(t);
  const latest = await pressConnect(t);
  await settle(t);

  expect([...held.keys()]).toEqual([live.account, latest.account]);
  expect(await install(t, live.serverId)).toMatchObject({ status: "connected", connectedAccountId: live.account });
});

test("an account Composio hands out again for the next sign-in is kept", async () => {
  sameAccount = "ca_same";
  const t = setup();
  await pressConnect(t);
  const second = await pressConnect(t);
  await settle(t);
  expect([...held.keys()]).toEqual(["ca_same"]);
  expect(await finish(t, second)).toContain('"ok":true');
});

describe("a sign-in nobody finished", () => {
  test.each([
    ["the person closed the window", () => {}],
    ["they approved the app, but the window never came back", (account: string) => void held.set(account, "ACTIVE")],
  ])("leaves no account behind after 40 minutes when %s", async (_label, arrange) => {
    const t = setup();
    const signIn = await pressConnect(t);
    arrange(signIn.account);
    const { attempt, ...rest } = await install(t, signIn.serverId);

    vi.advanceTimersByTime(39 * MINUTE);
    await cleanUp(t);
    expect([...held.keys()]).toEqual([signIn.account]);
    expect(await install(t, signIn.serverId)).toEqual({ ...rest, attempt });

    vi.advanceTimersByTime(2 * MINUTE);
    await cleanUp(t);
    expect([...held.keys()]).toEqual([]);
    expect(await install(t, signIn.serverId)).toEqual(rest);

    const again = await pressConnect(t);
    expect(again.serverId).toBe(signIn.serverId);
    expect(await finish(t, again)).toContain('"ok":true');
  });

  test("leaves no account behind when it came back while Composio was down", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    down = true;
    expect(await finish(t, signIn)).toContain('"ok":false');
    down = false;

    vi.advanceTimersByTime(41 * MINUTE);
    await cleanUp(t);
    expect([...held.keys()]).toEqual([]);
  });

  /** The window comes back at the last moment, and the clean-up runs `later`
   *  while Composio is still answering. */
  async function finishDuringCleanUp(t: T, signIn: Awaited<ReturnType<typeof pressConnect>>, later: number) {
    vi.advanceTimersByTime(30 * MINUTE);
    let ran = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!ran) {
        ran = true;
        vi.setSystemTime(Date.now() + later);
        await t.mutation(internal.connectors.rows.sweepCleanup, {});
      }
      return fakeComposio(input, init);
    });
    return await finish(t, signIn);
  }

  test("still connects when it came back at the last moment", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    expect(await finishDuringCleanUp(t, signIn, 9 * MINUTE)).toContain('"ok":true');
    await settle(t);
    expect([...held.keys()]).toEqual([signIn.account]);
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "connected", connectedAccountId: signIn.account });
  });

  test("connects nothing once the clean-up has closed it", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    expect(await finishDuringCleanUp(t, signIn, 11 * MINUTE)).toContain("This connection changed while you were signing in.");
    await settle(t);
    expect([...held.keys()]).toEqual([]);
    const { connections } = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(connections).toMatchObject([{ status: "pending", connectedAt: null, canRevoke: false }]);
  });

  test("connects nothing when the callback verifier sends it back after the clean-up", async () => {
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "true");
    const t = setup();
    const signIn = await pressConnect(t);
    vi.advanceTimersByTime(41 * MINUTE);
    await cleanUp(t);
    const late = t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: signIn.account });
    await expect(late).rejects.toThrow("doesn't match");
    await settle(t);
    expect([...held.keys()]).toEqual([]);
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "pending" });
  });

  test("leaves a newer one alone", async () => {
    const t = setup();
    await pressConnect(t);
    vi.advanceTimersByTime(20 * MINUTE);
    const newer = await pressConnect(t);
    vi.advanceTimersByTime(21 * MINUTE);
    await cleanUp(t);
    expect([...held.keys()]).toEqual([newer.account]);
    expect(await finish(t, newer)).toContain('"ok":true');
  });

  test("leaves a connection that works alone", async () => {
    const t = setup();
    const live = await pressConnect(t);
    await finish(t, live);
    await settle(t);
    const working = await install(t, live.serverId);

    vi.advanceTimersByTime(41 * MINUTE);
    await cleanUp(t);
    expect(await install(t, live.serverId)).toEqual(working);

    await pressConnect(t);
    vi.advanceTimersByTime(41 * MINUTE);
    await cleanUp(t);
    expect([...held.keys()]).toEqual([live.account]);
    expect(await install(t, live.serverId)).toEqual(working);
  });

  test.each(["needs_reconnect", "error"] as const)("keeps the app's status when that is %s", async (status) => {
    const t = setup();
    const live = await pressConnect(t);
    await finish(t, live);
    await settle(t);
    const before = { ...(await install(t, live.serverId)), status, error: "Reconnect to keep using it." };
    await t.run((ctx) => ctx.db.patch(live.serverId, { composio: before as Doc<"mcpServers">["composio"] }));

    await pressConnect(t);
    vi.advanceTimersByTime(41 * MINUTE);
    await cleanUp(t);
    expect([...held.keys()]).toEqual([live.account]);
    expect(await install(t, live.serverId)).toEqual(before);
  });

  test("is cleaned up in the next run when there are more than 100", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (let i = 0; i < 101; i++) {
        await ctx.db.insert("mcpServers", {
          userId: `user_${i}`,
          name: "Gmail",
          url: "https://backend.composio.dev",
          enabled: true,
          composio: {
            toolkit: "gmail",
            status: "pending",
            attempt: { id: `try_${i}`, connectedAccountId: `ca_${i}`, startedAt: Date.now() },
          },
          createdAt: 0,
          updatedAt: 0,
        });
      }
    });
    const unfinished = () =>
      t.run(async (ctx) => {
        const rows = await ctx.db.query("mcpServers").collect();
        return rows.filter(({ composio }) => composio && "attempt" in composio).length;
      });
    vi.advanceTimersByTime(41 * MINUTE);
    await t.mutation(internal.connectors.rows.sweepCleanup, {});
    expect(await unfinished()).toBe(1);
    await t.mutation(internal.connectors.rows.sweepCleanup, {});
    expect(await unfinished()).toBe(0);
  });
});
