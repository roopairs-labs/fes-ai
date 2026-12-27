/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

// Installing an app that needs no sign-in saves the row, then connects it.
// When Composio fails in between, the row stays and can be connected later,
// which is what the store's "Finish connecting" button relies on.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };
const mallory = { subject: "user_mallory", issuer: "https://test", tokenIdentifier: "https://test|user_mallory" };

let composioUp: boolean;
let sessions: number;

beforeEach(() => {
  composioUp = false;
  sessions = 0;
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("CONVEX_SITE_URL", "https://fes-test.convex.site");
  vi.stubGlobal("fetch", async () => {
    if (!composioUp) return new Response("{}", { status: 503 });
    sessions += 1;
    return new Response(
      JSON.stringify({
        session_id: `trs_${sessions}`,
        mcp: { url: `https://backend.composio.dev/tool_router/trs_${sessions}/mcp` },
      }),
    );
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function failedInstall() {
  const t = convexTest(schema, modules);
  const id = await t.run(async (ctx) =>
    ctx.db.insert("integrations", {
      userId: "dev",
      name: "Hacker News",
      mcpUrl: "https://backend.composio.dev/v3/mcp/m1/mcp",
      authMode: "none",
      composio: { slug: "hackernews", authConfigId: "ac_1", mcpServerId: "m1", noAuth: true },
      enabled: true,
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  await expect(t.withIdentity(alice).action(api.integrationStore.install, { id })).rejects.toThrow();
  const listing = async () => (await t.withIdentity(alice).query(api.integrationStore.listStore, {}))[0]!;
  return { t, listing, serverId: (await listing()).installedServerId! };
}

test("the store shows it as installed but not connected", async () => {
  const { listing } = await failedInstall();
  expect(await listing()).toMatchObject({
    authMode: "none",
    composioConnect: false,
    installedServerId: expect.any(String),
    installedConnected: false,
  });
});

test("connecting it again finishes the same install, with no sign-in", async () => {
  const { t, listing, serverId } = await failedInstall();
  composioUp = true;

  const result = await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });

  expect(result).toEqual({ redirectUrl: null });
  expect(await listing()).toMatchObject({ installedServerId: serverId, installedConnected: true });
  expect(await t.run(async (ctx) => (await ctx.db.query("mcpServers").collect()).length)).toBe(1);
});

test("while Composio is still down it stays unconnected", async () => {
  const { t, listing, serverId } = await failedInstall();
  await expect(t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId })).rejects.toThrow();
  expect(await listing()).toMatchObject({ installedServerId: serverId, installedConnected: false });
});

test("nobody else can finish it", async () => {
  const { t, listing, serverId } = await failedInstall();
  composioUp = true;
  await expect(t.withIdentity(mallory).action(api.connectors.flow.reconnect, { serverId })).rejects.toThrow(
    "isn't yours",
  );
  expect(await listing()).toMatchObject({ installedConnected: false });
  expect(sessions).toBe(0);
});
