/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { CURATED_TOOLKITS } from "./catalog";
import { currentInstall } from "./rows";

/* Every request to Composio carries the app's one key, so each person gets so
   many a minute. Composio is a stand-in here that counts what reaches it. */

const modules = import.meta.glob("/convex/**/*.ts");
const person = (subject: string) => ({ subject, issuer: "https://test", tokenIdentifier: `https://test|${subject}` });
const ALICE = person("user_alice");
const BEN = person("user_ben");

const NO_SEARCHES_LEFT = "Too many searches. Please wait a minute.";
const NO_TRIES_LEFT = "Too many tries. Please wait a minute.";

let composioUp: boolean;
let requests: number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
  vi.stubEnv("CONVEX_SITE_URL", "https://fes-test.convex.site");
  composioUp = true;
  requests = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    requests += 1;
    if (!composioUp) return new Response("{}", { status: 503 });
    const { pathname } = new URL(String(input));
    if (pathname.endsWith("/toolkits")) return Response.json({ items: [] });
    if (pathname.endsWith("/tool_router/session")) {
      const session = `trs_${requests}`;
      return Response.json({
        session_id: session,
        mcp: { url: `https://backend.composio.dev/tool_router/${session}/mcp` },
      });
    }
    if (pathname.endsWith("/link")) {
      return Response.json({
        redirect_url: `https://connect.composio.dev/link/${requests}`,
        connected_account_id: `ca_${requests}`,
      });
    }
    return Response.json({ error: { message: "Not found" } }, { status: 404 });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const search = (t: T, who = ALICE) =>
  t.withIdentity(who).action(api.connectors.overview.searchCatalog, { search: "mail" });
const connect = (t: T, who = ALICE) => t.withIdentity(who).action(api.connectors.flow.connect, { toolkit: "gmail" });
const finish = (t: T, who = ALICE) =>
  t.withIdentity(who).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "made-up" });
const refresh = (t: T) => t.withIdentity(ALICE).action(api.connectors.sync.refreshIfStale, {});
const install = (t: T, id: Id<"integrations">) => t.withIdentity(ALICE).action(api.integrationStore.install, { id });

async function times(count: number, call: () => Promise<unknown>) {
  for (let i = 0; i < count; i += 1) await call();
}

/** Expects `call` to be refused with `message` before anything reaches Composio. */
async function expectNoneLeft(call: () => Promise<unknown>, message: string) {
  const before = requests;
  await expect(call()).rejects.toThrow(message);
  expect(requests).toBe(before);
}

test("someone can search 60 times a minute, whatever anybody else does", async () => {
  const t = setup();
  await times(60, () => search(t));
  expect(requests).toBe(60);

  await expectNoneLeft(() => search(t), NO_SEARCHES_LEFT);
  expect(await search(t, BEN)).toEqual([]);

  vi.advanceTimersByTime(60_000);
  expect(await search(t)).toEqual([]);
});

describe("starting a sign-in", () => {
  /** An app in the store. */
  const storeApp = (t: T, { noAuth }: { noAuth: boolean }) =>
    t.run((ctx) =>
      ctx.db.insert("integrations", {
        userId: "dev",
        name: "Hacker News",
        mcpUrl: "https://backend.composio.dev/v3/mcp/m1/mcp",
        authMode: "none",
        composio: { slug: "hackernews", authConfigId: "ac_1", mcpServerId: "m1", noAuth },
        enabled: true,
        status: "approved",
        createdAt: 1,
        updatedAt: 1,
      }),
    );

  /** Each way to start one. Setting it up can use one of the first minute's tries. */
  const WAYS: Record<string, (t: T) => Promise<() => Promise<unknown>>> = {
    "from Settings": async (t) => () => connect(t),
    "again, for a connection somebody has": async (t) => {
      const { serverId } = await connect(t);
      return () => t.withIdentity(ALICE).action(api.connectors.flow.reconnect, { serverId });
    },
    "for an app from the store": async (t) => {
      const { serverId } = await install(t, await storeApp(t, { noAuth: false }));
      return () => t.withIdentity(ALICE).action(api.integrationStore.startComposioConnect, { id: serverId });
    },
  };

  test.each(Object.keys(WAYS))("counts toward 12 a minute: %s", async (way) => {
    const t = setup();
    const start = await WAYS[way](t);
    vi.advanceTimersByTime(60_000);

    await times(12, start);
    await expectNoneLeft(start, NO_TRIES_LEFT);
    await expectNoneLeft(() => connect(t), NO_TRIES_LEFT);
    expect(await connect(t, BEN)).toMatchObject({ redirectUrl: expect.any(String) });

    vi.advanceTimersByTime(60_000);
    await start();
  });

  test("somebody else's connection is refused, and uses none of them", async () => {
    const t = setup();
    const { serverId } = await connect(t);
    const reconnect = () => t.withIdentity(BEN).action(api.connectors.flow.reconnect, { serverId });
    await times(20, () => expectNoneLeft(reconnect, "That connector isn't yours to connect."));

    await times(12, () => connect(t, BEN));
    await expectNoneLeft(() => connect(t, BEN), NO_TRIES_LEFT);
  });

  test("an app that needs no sign-in is kept, and can be connected a minute later", async () => {
    const t = setup();
    const id = await storeApp(t, { noAuth: true });
    await times(12, () => connect(t));
    await expectNoneLeft(() => install(t, id), NO_TRIES_LEFT);

    const app = async () => (await t.withIdentity(ALICE).query(api.integrationStore.listStore, {}))[0]!;
    const { installedServerId, installedConnected } = await app();
    expect(installedConnected).toBe(false);

    vi.advanceTimersByTime(60_000);
    const serverId = installedServerId as Id<"mcpServers">;
    await t.withIdentity(ALICE).action(api.connectors.flow.reconnect, { serverId });
    expect(await app()).toMatchObject({ installedServerId, installedConnected: true });
  });
});

test("finishing a sign-in has its own 12 a minute", async () => {
  const t = setup();
  await times(60, () => search(t));
  await times(12, () => connect(t));

  await times(12, () => expect(finish(t)).rejects.toThrow("The sign-in didn't finish. Try connecting again."));
  await expectNoneLeft(() => finish(t), NO_TRIES_LEFT);
  await connect(t, BEN);
  await expect(finish(t, BEN)).rejects.toThrow("The sign-in didn't finish.");
});

test("opening that page with nothing to finish uses none of them, and has 12 of its own", async () => {
  const t = setup();
  const over = () => expect(finish(t)).rejects.toThrow("This sign-in already finished or was cancelled.");
  await times(12, over);
  expect(requests).toBe(12);
  await expectNoneLeft(() => finish(t), NO_TRIES_LEFT);

  const { serverId } = await connect(t);
  await times(12, () => expect(finish(t)).rejects.toThrow("The sign-in didn't finish."));
  await expectNoneLeft(() => finish(t), NO_TRIES_LEFT);

  // That sign-in came back and failed, so it isn't waiting any more.
  await t.run(async (ctx) => {
    const install = currentInstall(await ctx.db.get(serverId))!;
    await ctx.db.patch(serverId, { composio: { ...install, attempt: { ...install.attempt!, usedAt: 1 } } });
  });
  vi.advanceTimersByTime(60_000);
  await over();
});

test("opening the list of apps asks Composio 5 times a minute at most, and never fails", async () => {
  const t = setup();
  composioUp = false;
  // Connected on a session that isn't set up for its account, so each refresh
  // queues that work too.
  await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: ALICE.subject,
      name: "Gmail",
      url: "https://backend.composio.dev/tool_router/trs_1/mcp",
      enabled: true,
      authMode: "headers",
      headers: [],
      composio: { toolkit: "gmail", status: "connected", connectedAccountId: "ca_1", sessionId: "trs_1" },
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  const queued = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length);

  await times(5, () => refresh(t));
  expect(requests).toBe(5 * CURATED_TOOLKITS.length);
  const jobs = await queued();
  expect(jobs).toBeGreaterThan(0);

  await times(3, async () => expect(await refresh(t)).toBeNull());
  expect(requests).toBe(5 * CURATED_TOOLKITS.length);
  expect(await queued()).toBe(jobs);
});
