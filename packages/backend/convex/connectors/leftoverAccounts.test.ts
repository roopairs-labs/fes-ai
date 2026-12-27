/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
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

const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.runAllTimers());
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

test("nor does one finished after the newer one, or after the app was disconnected", async () => {
  vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "true");
  const t = setup();
  const redeem = (account: string) =>
    t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: account });
  const older = await pressConnect(t);
  const newer = await pressConnect(t);
  await redeem(newer.account);
  await expect(redeem(older.account)).rejects.toThrow("already finished or was cancelled");
  await settle(t);
  expect([...held.keys()]).toEqual([newer.account]);

  const again = await pressConnect(t);
  await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId: again.serverId });
  await expect(redeem(again.account)).rejects.toThrow("already finished or was cancelled");
  await settle(t);
  expect([...held.keys()]).toEqual([]);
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
