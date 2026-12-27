/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import schema from "../schema";

// Settings says which account a connection uses ("sam@example.com"), as
// Composio reports it once someone has signed in. `fetch` is a fake Composio.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };

/** Connected account id -> the name Composio has for it. */
let names: Map<string, string>;
/** Name lookups that get no answer from Composio. */
let unreachable: boolean;
let links: number;
let sessions: number;
let lookups: string[];

function fakeComposio(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = new URL(String(input));
  const path = url.pathname.replace("/api/v3.1", "");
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
    return json({
      redirect_url: `https://connect.composio.dev/link/ln_${links}`,
      connected_account_id: `ca_${links}`,
    });
  }
  if (path === "/connected_accounts/complete_auth") {
    return json({ connected_account_id: `ca_${links}`, toolkit_slug: "gmail" });
  }
  if (init?.method === undefined || init.method === "GET") {
    const id = path.split("/").pop()!;
    if (path.startsWith("/connected_accounts/")) {
      lookups.push(id);
      if (unreachable) return json({ error: { message: "upstream connect error" } }, 503);
      const displayName = names.get(id);
      return json({
        id,
        status: "ACTIVE",
        toolkit: { slug: "gmail" },
        state: { authScheme: "OAUTH2", val: { status: "ACTIVE", ...(displayName ? { displayName } : {}) } },
      });
    }
    return json({ items: [] });
  }
  return json({ success: true });
}

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.runAllTimers());
const openSettings = async (t: T) => {
  await t.withIdentity(alice).action(api.connectors.sync.refreshIfStale, {});
  await settle(t);
};

/** Signs in to Gmail the way the app does, on Composio's newest account. */
async function connectGmail(t: T): Promise<Id<"mcpServers">> {
  const { serverId } = await t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit: "gmail" });
  await t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" });
  return serverId;
}

async function connection(t: T) {
  const { connections } = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
  return connections[0];
}

/** A connection from before FES AI asked for names. */
async function forgetName(t: T, serverId: Id<"mcpServers">) {
  await t.run(async (ctx) => {
    const { accountName: _, ...install } = (await ctx.db.get(serverId))!.composio as { accountName?: string };
    await ctx.db.patch(serverId, { composio: install as never });
  });
}

beforeEach(() => {
  names = new Map([["ca_1", "sam@example.com"]]);
  unreachable = false;
  links = 0;
  sessions = 0;
  lookups = [];
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "true");
  vi.stubEnv("CONVEX_SITE_URL", "https://fes-test.convex.site");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => fakeComposio(input, init)));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a new connection says which account signed in", async () => {
  const t = setup();
  await connectGmail(t);
  await settle(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: "sam@example.com" });
});

test("an app that gives no name has none, and is asked only once", async () => {
  names.clear();
  const t = setup();
  await connectGmail(t);
  await settle(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: null });
  const asked = lookups.length;
  await openSettings(t);
  expect(lookups).toHaveLength(asked);
});

test("a failed lookup leaves the connection working, and Settings asks again", async () => {
  const t = setup();
  await connectGmail(t);
  unreachable = true;
  await settle(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: null });
  unreachable = false;
  await openSettings(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: "sam@example.com" });
});

test("a connection made before names existed gets one when Settings opens", async () => {
  const t = setup();
  const serverId = await connectGmail(t);
  await settle(t);
  await forgetName(t, serverId);
  expect(await connection(t)).toMatchObject({ account: null });
  await openSettings(t);
  expect(await connection(t)).toMatchObject({ account: "sam@example.com" });
});

test("reconnecting with another account never shows the old one's name", async () => {
  names.set("ca_2", "dispatch@example.com");
  const t = setup();
  await connectGmail(t);
  await settle(t);
  await connectGmail(t);
  expect(await connection(t)).toMatchObject({ account: null });
  await settle(t);
  expect(await connection(t)).toMatchObject({ account: "dispatch@example.com" });
});

test("a name that arrives late isn't put on a newer account", async () => {
  const t = setup();
  const serverId = await connectGmail(t);
  await settle(t);
  await connectGmail(t);
  await t.mutation(internal.connectors.rows.setAccountName, {
    serverId,
    connectedAccountId: "ca_1",
    accountName: "sam@example.com",
  });
  expect(await connection(t)).toMatchObject({ account: null });
});

test("saving the name keeps approvals for the connection valid", async () => {
  const t = setup();
  const serverId = await connectGmail(t);
  await settle(t);
  await forgetName(t, serverId);
  const revision = () => t.run(async (ctx) => mcpServerRevision((await ctx.db.get(serverId))!));
  const before = await revision();
  await openSettings(t);
  expect(await connection(t)).toMatchObject({ account: "sam@example.com" });
  expect(await revision()).toBe(before);
});
