/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { MAX_MCP_SERVERS_PER_USER } from "../mcpServers";
import schema from "../schema";

/* Every server a user has rides each chat turn's prompt, so one user can
   have at most MAX_MCP_SERVERS_PER_USER of them. Adding a custom server or
   installing one from the store past that is refused with a plain message;
   other users are unaffected. */

const modules = import.meta.glob("/convex/**/*.ts");

// Run in invite_only with seated users, so the cap is checked behind the
// real access gate.
beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function setup() {
  const t = convexTest(schema, modules);
  return t;
}

async function seat(t: ReturnType<typeof convexTest>, userId: string) {
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: userId,
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId,
      email: `${userId}@acme.test`,
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

async function fill(t: ReturnType<typeof convexTest>, userId: string, count: number) {
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i += 1) {
      await ctx.db.insert("mcpServers", {
        userId,
        name: `Server ${i}`,
        url: `https://s${i}.example.com/mcp`,
        enabled: true,
        authMode: "headers",
        headers: [],
        createdAt: i,
        updatedAt: i,
      });
    }
  });
}

const add = (t: ReturnType<typeof convexTest>, subject: string) =>
  t.withIdentity({ subject }).mutation(api.mcpServers.addServer, {
    name: "One more",
    url: "https://more.example.com/mcp",
  });

describe("MCP servers per user", () => {
  test("adding below the cap works", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "bob", MAX_MCP_SERVERS_PER_USER - 1);
    await expect(add(t, "bob")).resolves.toBeTruthy();
  });

  test("adding at the cap is refused plainly", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "bob", MAX_MCP_SERVERS_PER_USER);
    await expect(add(t, "bob")).rejects.toThrow(
      `You can connect up to ${MAX_MCP_SERVERS_PER_USER} servers. Remove one to add another.`,
    );
    const count = await t.run(
      async (ctx) =>
        (await ctx.db.query("mcpServers").withIndex("by_user", (q) => q.eq("userId", "bob")).collect())
          .length,
    );
    expect(count).toBe(MAX_MCP_SERVERS_PER_USER);
  });

  test("another user's servers don't count", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "carol", MAX_MCP_SERVERS_PER_USER);
    await expect(add(t, "bob")).resolves.toBeTruthy();
  });

  test("a store install at the cap is refused too", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "bob", MAX_MCP_SERVERS_PER_USER);
    const id = await t.run(async (ctx) =>
      ctx.db.insert("integrations", {
        userId: "dev",
        name: "Tracker",
        mcpUrl: "https://tracker.example.com/mcp",
        enabled: true,
        status: "approved",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await expect(
      t.withIdentity({ subject: "bob" }).mutation(internal.integrationStore.installInternal, { id }),
    ).rejects.toThrow(/up to 25 servers/);
  });
});

describe("connector rows count toward the same cap", () => {
  const LIMIT = `You can connect up to ${MAX_MCP_SERVERS_PER_USER} servers. Remove one to add another.`;

  /** Composio stand-in that records every request and answers 500, so a
   *  connect that gets past the cap fails at Composio, not at the cap. */
  function stubComposio() {
    const calls: string[] = [];
    vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
    vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        calls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        return new Response(JSON.stringify({ error: { message: "down" } }), { status: 500 });
      }),
    );
    return calls;
  }

  async function connectorRow(t: ReturnType<typeof setup>, userId: string, toolkit: string) {
    return t.run((ctx) =>
      ctx.db.insert("mcpServers", {
        userId,
        name: toolkit,
        url: "https://composio.invalid/pending",
        enabled: true,
        authMode: "headers",
        headers: [],
        composio: { toolkit, status: "pending" },
        createdAt: 1,
        updatedAt: 1,
      }),
    );
  }

  const rowCount = (t: ReturnType<typeof setup>, userId: string) =>
    t.run(
      async (ctx) =>
        (await ctx.db.query("mcpServers").withIndex("by_user", (q) => q.eq("userId", userId)).collect()).length,
    );

  test("at the cap, a new connector is refused before any Composio call", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "bob", MAX_MCP_SERVERS_PER_USER);
    const calls = stubComposio();
    // Not curated or cached, so without the pre-check the name lookup would
    // reach Composio first.
    await expect(
      t.withIdentity({ subject: "bob" }).action(api.connectors.flow.connect, { toolkit: "some_new_app" }),
    ).rejects.toThrow(LIMIT);
    expect(calls).toEqual([]);
    expect(await rowCount(t, "bob")).toBe(MAX_MCP_SERVERS_PER_USER);
  });

  test("the row write refuses a new connector at the cap on its own", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "bob", MAX_MCP_SERVERS_PER_USER);
    await expect(
      t.mutation(internal.connectors.rows.ensureConnectorRow, { userId: "bob", toolkit: "gmail", name: "Gmail" }),
    ).rejects.toThrow(LIMIT);
    expect(await rowCount(t, "bob")).toBe(MAX_MCP_SERVERS_PER_USER);
  });

  test("reconnecting an existing connector at the cap is not counted as new", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "bob", MAX_MCP_SERVERS_PER_USER - 1);
    const gmail = await connectorRow(t, "bob", "gmail");
    expect(await rowCount(t, "bob")).toBe(MAX_MCP_SERVERS_PER_USER);

    expect(
      await t.mutation(internal.connectors.rows.ensureConnectorRow, { userId: "bob", toolkit: "gmail", name: "Gmail" }),
    ).toBe(gmail);
    const calls = stubComposio();
    // Past the cap check: it reaches Composio (which the stub fails), and
    // no row is added.
    const error = await t
      .withIdentity({ subject: "bob" })
      .action(api.connectors.flow.connect, { toolkit: "gmail" })
      .then(() => null, (e: Error) => e);
    expect(error?.message ?? "").not.toContain("servers. Remove one");
    expect(calls.length).toBeGreaterThan(0);
    const reconnectError = await t
      .withIdentity({ subject: "bob" })
      .action(api.connectors.flow.reconnect, { serverId: gmail })
      .then(() => null, (e: Error) => e);
    expect(reconnectError?.message ?? "").not.toContain("servers. Remove one");
    expect(await rowCount(t, "bob")).toBe(MAX_MCP_SERVERS_PER_USER);
  });

  test("below the cap, a new connector row is created", async () => {
    const t = setup();
    await seat(t, "bob");
    await fill(t, "bob", MAX_MCP_SERVERS_PER_USER - 1);
    await t.mutation(internal.connectors.rows.ensureConnectorRow, { userId: "bob", toolkit: "gmail", name: "Gmail" });
    expect(await rowCount(t, "bob")).toBe(MAX_MCP_SERVERS_PER_USER);
  });
});
