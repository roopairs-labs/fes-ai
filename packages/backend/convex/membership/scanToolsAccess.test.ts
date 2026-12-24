/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Console > integration form > Scan tools (integrations.scanTools). The
   guarded action checks access at entry; the seat is read again right
   before the first network call and before every MCP request after it.
   A member removed in between sends nothing further, and a seat read that
   fails counts as a denial (fail closed). The gate's seat reads are refused
   (or thrown) from the Nth one on, which pins the race. */

const gate = { calls: 0, denyFrom: Infinity, throwFrom: Infinity };
vi.mock("/convex/membership/guard.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./guard")>();
  return {
    ...actual,
    isStillAllowed: async (...args: Parameters<typeof actual.isStillAllowed>) => {
      if (new Error().stack?.includes("turnAccess")) {
        gate.calls += 1;
        if (gate.calls >= gate.throwFrom) throw new Error("read failed");
        if (gate.calls >= gate.denyFrom) return false;
      }
      return await actual.isStillAllowed(...args);
    },
  };
});

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const MCP_URL = "https://mcp.example.com/mcp";

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function seatBob(t: T) {
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme Kitchens",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

function fakeNetwork() {
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method: string; id?: number };
      sent.push(body.method);
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "initialize") return reply({});
      if (body.method === "tools/list") return reply({ tools: [{ name: "list_orders" }] });
      return new Response(null, { status: 202 });
    }),
  );
  return sent;
}

const scan = (t: T) => t.withIdentity(BOB).action(api.integrations.scanTools, { url: MCP_URL });

beforeEach(() => {
  gate.calls = 0;
  gate.denyFrom = Infinity;
  gate.throwFrom = Infinity;
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("scanTools and the access gate", () => {
  test("a seated member's scan lists tools", async () => {
    const t = setup();
    await seatBob(t);
    const sent = fakeNetwork();
    const res = await scan(t);
    expect(res.ok).toBe(true);
    expect(res.tools.map((tool) => tool.name)).toEqual(["list_orders"]);
    expect(sent).toContain("tools/list");
  });

  test("removed after entry, before the network: nothing is sent", async () => {
    const t = setup();
    await seatBob(t);
    const sent = fakeNetwork();
    gate.denyFrom = 1;
    const res = await scan(t);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/access has ended/i);
    expect(sent).toEqual([]);
  });

  test("removed after the handshake: no tools/list request", async () => {
    const t = setup();
    await seatBob(t);
    const sent = fakeNetwork();
    gate.denyFrom = 3;
    const res = await scan(t);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/access has ended/i);
    expect(sent).not.toContain("tools/list");
  });

  test("a seat read that fails is a denial", async () => {
    const t = setup();
    await seatBob(t);
    const sent = fakeNetwork();
    gate.throwFrom = 1;
    const res = await scan(t);
    expect(res.ok).toBe(false);
    expect(sent).toEqual([]);
  });
});
