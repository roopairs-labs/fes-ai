/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* Settings > MCP servers > Test: the OAuth refresh POST and every MCP request
   go out through the caller's access gate. A member removed while the test
   runs sends nothing further, and the row is left as it was (no recorded
   result, no expired mark, no token change). The gate's seat reads are
   refused from the Nth one on, which pins the race. */

const gate = { calls: 0, denyFrom: Infinity };
vi.mock("/convex/membership/guard.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./guard")>();
  return {
    ...actual,
    isStillAllowed: async (...args: Parameters<typeof actual.isStillAllowed>) => {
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
const TOKEN_URL = "https://auth.example.com/token";
const MCP_URL = "https://mcp.example.com/mcp";

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function seed(t: T): Promise<Id<"mcpServers">> {
  const refreshTokenCipher = await encryptSecret("refresh-1");
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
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
    return await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: MCP_URL,
      enabled: true,
      authMode: "oauth",
      headers: [],
      oauth: {
        clientId: "client-1",
        authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: TOKEN_URL,
        refreshTokenCipher,
        connected: true,
      },
      createdAt: now,
      updatedAt: now,
    });
  });
}

function fakeNetwork() {
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        sent.push("token");
        return Response.json({ access_token: "access-2", expires_in: 3600 });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as { method: string; id?: number };
      sent.push(body.method);
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "initialize") return reply({});
      if (body.method === "tools/list") return reply({ tools: [{ name: "list_issues" }] });
      return new Response(null, { status: 202 });
    }),
  );
  return sent;
}

const runTest = (t: T, id: Id<"mcpServers">) =>
  t.withIdentity(BOB).action(api.mcpServers.testConnection, { id, url: MCP_URL });

beforeEach(() => {
  gate.calls = 0;
  gate.denyFrom = Infinity;
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("testConnection and the access gate", () => {
  test("a seated member's test refreshes the grant and lists tools", async () => {
    const t = setup();
    const id = await seed(t);
    const sent = fakeNetwork();
    const res = await runTest(t, id);
    expect(res.ok).toBe(true);
    expect(sent[0]).toBe("token");
    expect(sent).toContain("tools/list");
  });

  test("removed before the refresh: no token POST, no MCP request, row untouched", async () => {
    const t = setup();
    const id = await seed(t);
    const before = await t.run((ctx) => ctx.db.get(id));
    const sent = fakeNetwork();
    gate.denyFrom = 1;
    const res = await runTest(t, id);
    expect(res.ok).toBe(false);
    expect(res.error).not.toMatch(/expired/i);
    expect(sent).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
  });

  test("removed after the refresh: no MCP request and no recorded result", async () => {
    const t = setup();
    const id = await seed(t);
    const sent = fakeNetwork();
    gate.denyFrom = 2;
    const res = await runTest(t, id);
    expect(res.ok).toBe(false);
    expect(sent).toEqual(["token"]);
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.lastError).toBeUndefined();
    expect(row?.lastConnectedAt).toBeUndefined();
    expect(row?.authExpiredAt).toBeUndefined();
  });
});
