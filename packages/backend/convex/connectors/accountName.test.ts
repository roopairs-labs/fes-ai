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

type Answer = (signal: AbortSignal | null | undefined) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const down: Answer = () => json({ error: { message: "upstream connect error" } }, 503);
/** Takes the request and never answers. */
const silent: Answer = (signal) =>
  new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
/** Starts to answer, then stops. */
const stalled: Answer = (signal) =>
  new Response(
    new ReadableStream({
      start(body) {
        body.enqueue(new TextEncoder().encode('{"id":"ca_1",'));
        signal?.addEventListener("abort", () => body.error(signal.reason));
      },
    }),
  );

/** Connected account id -> the name Composio has for it. */
let names: Map<string, string>;
/** What Composio does with a name lookup instead of answering it. */
let trouble: Answer | null;
/** The app each sign-in link was made for: ca_1 is the first. */
let linked: string[];
let sessions: number;
let lookups: string[];

function fakeComposio(input: RequestInfo | URL, init?: RequestInit): Response | Promise<Response> {
  const url = new URL(String(input));
  const path = url.pathname.replace("/api/v3.1", "");
  if (path === "/tool_router/session") {
    sessions += 1;
    return json({
      session_id: `trs_${sessions}`,
      mcp: { url: `https://backend.composio.dev/tool_router/trs_${sessions}/mcp` },
    });
  }
  if (path.endsWith("/link")) {
    linked.push((JSON.parse(String(init?.body)) as { toolkit: string }).toolkit);
    return json({
      redirect_url: `https://connect.composio.dev/link/ln_${linked.length}`,
      connected_account_id: `ca_${linked.length}`,
    });
  }
  if (path === "/connected_accounts/complete_auth") {
    return json({ connected_account_id: `ca_${linked.length}`, toolkit_slug: linked.at(-1) });
  }
  if (init?.method === undefined || init.method === "GET") {
    const id = path.split("/").pop()!;
    if (path.startsWith("/connected_accounts/")) {
      lookups.push(id);
      if (trouble) return trouble(init?.signal);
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

/** Signs in to an app the way the app does, on Composio's newest account. */
async function connect(t: T, toolkit: string): Promise<Id<"mcpServers">> {
  const { serverId } = await t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit });
  await t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" });
  return serverId;
}
const connectGmail = (t: T) => connect(t, "gmail");

async function connections(t: T) {
  return (await t.withIdentity(alice).query(api.connectors.overview.overview, {})).connections;
}
const connection = async (t: T) => (await connections(t))[0];

/** A connection from before FES AI asked for names. */
async function forgetName(t: T, serverId: Id<"mcpServers">) {
  await t.run(async (ctx) => {
    const { accountName: _, ...install } = (await ctx.db.get(serverId))!.composio as { accountName?: string };
    await ctx.db.patch(serverId, { composio: install as never });
  });
}

beforeEach(() => {
  names = new Map([["ca_1", "sam@example.com"]]);
  trouble = null;
  linked = [];
  sessions = 0;
  lookups = [];
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "true");
  vi.stubEnv("CONVEX_SITE_URL", "https://fes-test.convex.site");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => fakeComposio(input, init)));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // The real one keeps to the real clock, which these tests don't wait for.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return stop.signal;
  });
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
  trouble = down;
  await settle(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: null });
  trouble = null;
  await openSettings(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: "sam@example.com" });
});

test.each([
  ["never answers", silent],
  ["stops halfway through its answer", stalled],
])("when Composio %s, the lookup ends, saves nothing, and Settings asks again", async (_what, answer) => {
  const t = setup();
  await connectGmail(t);
  trouble = answer;
  await settle(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: null });
  expect(console.warn).toHaveBeenCalledWith(expect.any(String), "Composio didn't answer in time.");
  trouble = null;
  await openSettings(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: "sam@example.com" });
});

test.each([
  ["an error page", "<html><h1>Bad gateway</h1></html>"],
  ["an answer cut short", '{"id":"ca_1","state":{"val":{"displayN'],
  ["another account's answer", '{"id":"ca_9","state":{"val":{"displayName":"other@example.com"}}}'],
])("%s with status 200 isn't taken as the answer, and Settings asks again", async (_what, body) => {
  const t = setup();
  await connectGmail(t);
  trouble = () => new Response(body, { status: 200 });
  await settle(t);
  expect(await connection(t)).toMatchObject({ status: "connected", account: null });
  trouble = null;
  await openSettings(t);
  expect(await connection(t)).toMatchObject({ account: "sam@example.com" });
});

/* Chat replies are background jobs too, and Convex runs few at once. */
test("one visit to Settings takes one background job, however many apps have no name", async () => {
  names = new Map([["ca_1", "sam@example.com"], ["ca_2", "sam-r"], ["ca_3", "Acme HVAC"]]);
  const t = setup();
  for (const toolkit of ["gmail", "slack", "hubspot"]) {
    const serverId = await connect(t, toolkit);
    await settle(t);
    await forgetName(t, serverId);
  }
  await t.withIdentity(alice).action(api.connectors.sync.refreshIfStale, {});
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(jobs.filter((job) => job.state.kind === "pending")).toHaveLength(1);
  await settle(t);
  expect((await connections(t)).map((c) => c.account)).toEqual(["sam@example.com", "sam-r", "Acme HVAC"]);
});

test("one failed lookup doesn't cost the other apps their names", async () => {
  names.set("ca_2", "sam-r");
  const t = setup();
  for (const toolkit of ["gmail", "slack"]) {
    const serverId = await connect(t, toolkit);
    await settle(t);
    await forgetName(t, serverId);
  }
  trouble = (signal) => {
    trouble = null;
    return down(signal);
  };
  await openSettings(t);
  expect((await connections(t)).map((c) => c.account)).toEqual([null, "sam-r"]);
  // On a real server, a job that throws takes its unfinished lookups with it.
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(jobs.map((job) => job.state.kind)).not.toContain("failed");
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

test("Composio isn't asked about someone who has just lost their seat", async () => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  const t = setup();
  const seatId = await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: alice.subject,
      kind: "company",
      createdAt: 0,
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId: alice.subject,
      email: "alice@acme.test",
      role: "owner",
      status: "active",
      createdAt: 0,
      updatedAt: 0,
    });
  });
  await connectGmail(t);
  await t.run((ctx) => ctx.db.patch(seatId, { status: "removed" }));
  await settle(t);
  expect(lookups).toEqual([]);
});

test("a very long name is cut to 200 characters", async () => {
  names.set("ca_1", "x".repeat(300));
  const t = setup();
  await connectGmail(t);
  await settle(t);
  expect((await connection(t))?.account).toBe("x".repeat(200));
});

test("Settings doesn't ask about an app that needs a reconnect", async () => {
  const t = setup();
  const serverId = await connectGmail(t);
  await settle(t);
  await forgetName(t, serverId);
  await t.run(async (ctx) => {
    const { composio } = (await ctx.db.get(serverId))!;
    await ctx.db.patch(serverId, { composio: { ...composio, status: "needs_reconnect" } as never });
  });
  const asked = lookups.length;
  await openSettings(t);
  expect(lookups).toHaveLength(asked);
});

test("an app installed from the store isn't asked about, because no screen shows its account", async () => {
  const t = setup();
  const serverId = await t.run(async (ctx) => {
    const integrationId = await ctx.db.insert("integrations", {
      userId: "user_admin",
      name: "Gmail",
      authMode: "none",
      tools: [],
      enabled: true,
      status: "approved",
      composio: { slug: "gmail", authConfigId: "ac_1", mcpServerId: "mcp_1" },
      createdAt: 0,
      updatedAt: 0,
    });
    return await ctx.db.insert("mcpServers", {
      userId: alice.subject,
      name: "Gmail",
      url: "https://backend.composio.dev/api/v3.1",
      enabled: true,
      authMode: "headers",
      headers: [],
      integrationId,
      composio: { toolkit: "gmail", status: "pending" },
      createdAt: 0,
      updatedAt: 0,
    });
  });
  await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
  await t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" });
  await openSettings(t);
  expect((await t.run((ctx) => ctx.db.get(serverId)))?.composio).toMatchObject({ status: "connected" });
  expect(lookups).toEqual([]);
});
