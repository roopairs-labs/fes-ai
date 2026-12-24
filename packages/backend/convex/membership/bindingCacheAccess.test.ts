/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { BINDING_READ_ALLOWLIST } from "../agentKit/policy";
import { mcpServerRevision } from "../agentKit/binding";
import schema from "../schema";

/* Cached and stale binding results, and cache writes, against the seat.
   The race (seat active at the binding's first access read, gone by the
   time cached data would leave) is pinned by refusing the access gate's
   seat reads from the Nth one on. */

const gate = { calls: 0, denyFrom: Infinity };
vi.mock("/convex/membership/guard.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./guard")>();
  return {
    ...actual,
    isStillAllowed: async (...args: Parameters<typeof actual.isStillAllowed>) => {
      // membership/turnAccess:stillAllowed is the read behind every gate.
      if (new Error().stack?.includes("turnAccess")) {
        gate.calls += 1;
        if (gate.calls >= gate.denyFrom) return false;
      }
      return await actual.isStillAllowed(...args);
    },
  };
});

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const MCP_URL = "https://backend.composio.dev/tool_router/trs_1/mcp";
const allowlist = BINDING_READ_ALLOWLIST as Record<string, readonly string[]>;

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: MCP_URL,
      enabled: true,
      authMode: "headers",
      headers: [],
      composio: { toolkit: "tracker", status: "connected", sessionId: "trs_1" },
      createdAt: now,
      updatedAt: now,
    });
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "t", createdAt: now, updatedAt: now });
    const messageId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      phases: [
        {
          kind: "chart",
          chart: {
            type: "bar",
            title: "Open issues",
            categories: ["a"],
            series: [{ name: "count", values: [1] }],
            binding: { integration: "Tracker", tool: "list_issues", categoryField: "team", aggregate: "count" },
          },
        },
      ],
    });
    return { seat, serverId, messageId };
  });
}

function fakeMcp() {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method: string; id?: number };
      calls.push(body.method);
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "initialize") return reply({});
      if (body.method === "tools/call") {
        return reply({ content: [{ type: "text", text: JSON.stringify([{ team: "east" }]) }] });
      }
      return new Response(null, { status: 202 });
    }),
  );
  return calls;
}

const chart = (t: T, messageId: Id<"messages">) =>
  t.withIdentity(BOB).action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });

beforeEach(() => {
  gate.calls = 0;
  gate.denyFrom = Infinity;
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  allowlist.tracker = ["list_issues"];
});
afterEach(() => {
  delete allowlist.tracker;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("cached and stale binding data", () => {
  test("a fresh cached result is not returned once the seat has gone", async () => {
    const t = setup();
    const { messageId } = await seed(t);
    fakeMcp();
    expect((await chart(t, messageId)).ok).toBe(true);
    // Next read: the first gate read passes, every later one is refused.
    gate.calls = 0;
    gate.denyFrom = 2;
    const second = await chart(t, messageId);
    expect(second.ok).toBe(false);
  });

  test("a stale result served when out of budget is not returned once the seat has gone", async () => {
    const t = setup();
    const { messageId } = await seed(t);
    const calls = fakeMcp();
    expect((await chart(t, messageId)).ok).toBe(true);
    await t.run(async (ctx) => {
      // Spend the budget and age the cache past its TTL.
      const usage = await ctx.db.query("artifactBindingUsage").first();
      await ctx.db.patch(usage!._id, { count: 1_000, windowStart: Date.now() });
      const cached = await ctx.db.query("artifactBindingCache").first();
      await ctx.db.patch(cached!._id, { fetchedAt: Date.now() - 10 * 60_000 });
    });
    const before = calls.length;
    gate.calls = 0;
    gate.denyFrom = 2;
    const stale = await chart(t, messageId);
    expect(stale.ok).toBe(false);
    expect(calls.length).toBe(before);
  });
});

describe("cached data and the connector's current state", () => {
  test("a cache entry is not served once the connector is disabled or not ready", async () => {
    const t = setup();
    const { serverId, messageId } = await seed(t);
    fakeMcp();
    expect((await chart(t, messageId)).ok).toBe(true);
    // Disabled between the server snapshot and the cache read: simulated by
    // reading the cache directly with the snapshot's revision.
    const revision = await t.run(async (ctx) => mcpServerRevision((await ctx.db.get(serverId))!));
    const entry = await t.run((ctx) => ctx.db.query("artifactBindingCache").first());
    const read = () =>
      t.query(internal.artifactData.readCachedBinding, {
        scope: entry!.scope,
        bindingId: entry!.bindingId,
        argsKey: entry!.argsKey,
        userId: "bob",
        serverId,
        revision,
      });
    expect(await read()).not.toBeNull();
    await t.run((ctx) => ctx.db.patch(serverId, { enabled: false }));
    expect(await read()).toBeNull();
    await t.run((ctx) =>
      ctx.db.patch(serverId, {
        enabled: true,
        composio: { toolkit: "tracker", status: "needs_reconnect", sessionId: "trs_1" },
      }),
    );
    expect(await read()).toBeNull();
  });

  test("a write for a disabled connector writes nothing", async () => {
    const t = setup();
    const { serverId } = await seed(t);
    const revision = await t.run(async (ctx) => mcpServerRevision((await ctx.db.get(serverId))!));
    await t.run((ctx) => ctx.db.patch(serverId, { enabled: false }));
    expect(
      await t.mutation(internal.artifactData.writeCachedBinding, {
        scope: "chart:x:0",
        bindingId: "chart",
        argsKey: "k",
        value: "[]",
        ok: true,
        userId: "bob",
        serverId,
        revision,
      }),
    ).toEqual({ written: false, reason: "changed" });
  });
});

describe("cache writes", () => {
  async function write(t: T, serverId: Id<"mcpServers">, revision: string) {
    return await t.mutation(internal.artifactData.writeCachedBinding, {
      scope: "chart:x:0",
      bindingId: "chart",
      argsKey: "k",
      value: "[]",
      ok: true,
      userId: "bob",
      serverId,
      revision,
    });
  }
  const revisionOf = (t: T, serverId: Id<"mcpServers">) =>
    t.run(async (ctx) => mcpServerRevision((await ctx.db.get(serverId))!));

  test("a write for a removed member writes nothing", async () => {
    const t = setup();
    const { seat, serverId } = await seed(t);
    const revision = await revisionOf(t, serverId);
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
    expect(await write(t, serverId, revision)).toEqual({ written: false, reason: "access" });
    expect(await t.run((ctx) => ctx.db.query("artifactBindingCache").collect())).toEqual([]);
  });

  test("a write for a changed or deleted connector writes nothing", async () => {
    const t = setup();
    const { serverId } = await seed(t);
    const revision = await revisionOf(t, serverId);
    await t.run((ctx) =>
      ctx.db.patch(serverId, {
        composio: { toolkit: "tracker", status: "connected", sessionId: "trs_1", connectedAccountId: "ca_2" },
      }),
    );
    expect(await write(t, serverId, revision)).toEqual({ written: false, reason: "changed" });
    await t.run((ctx) => ctx.db.delete(serverId));
    expect(await write(t, serverId, revision)).toEqual({ written: false, reason: "changed" });
    expect(await t.run((ctx) => ctx.db.query("artifactBindingCache").collect())).toEqual([]);
  });

  test("a current seat and connector write normally", async () => {
    const t = setup();
    const { serverId } = await seed(t);
    const result = await write(t, serverId, await revisionOf(t, serverId));
    expect(result.written).toBe(true);
  });
});
