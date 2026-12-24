/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");

const admin = { subject: "user_admin", issuer: "test", role: "admin" };

type Call = { method: string; path: string; body: unknown };

/** A fake Composio for the store-listing add: toolkit, tools, auth config,
 *  MCP server. No network. */
function fakeComposio() {
  const calls: Call[] = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const handler = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body });
    if (url.pathname === "/api/v3/toolkits/github") {
      return json({ slug: "github", name: "GitHub", meta: { description: "Code hosting" } });
    }
    if (url.pathname === "/api/v3/tools") {
      return json({ items: [{ slug: "GITHUB_LIST_REPOS", name: "List repos" }] });
    }
    if (url.pathname === "/api/v3.1/auth_configs" && method === "POST") {
      return json({ toolkit: { slug: "github" }, auth_config: { id: "ac_new" } });
    }
    if (url.pathname === "/api/v3/mcp/servers" && method === "POST") {
      return json({ id: "mcp_new", mcp_url: "https://backend.composio.dev/v3/mcp/mcp_new/mcp" });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
  };
  return { calls, handler };
}

let composio: ReturnType<typeof fakeComposio>;

beforeEach(() => {
  composio = fakeComposio();
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubGlobal("fetch", vi.fn(composio.handler));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("store-listing auth configs and Composio's Tool Router flag", () => {
  test("a new listing creates its auth config on REST v3.1 with the flag on and records the marker", async () => {
    const t = convexTest(schema, modules);
    const { id } = await t.withIdentity(admin).action(api.composio.addToolkit, { slug: "github" });

    const create = composio.calls.filter((c) => c.path.endsWith("/auth_configs") && c.method === "POST");
    expect(create).toEqual([
      {
        method: "POST",
        path: "/api/v3.1/auth_configs",
        body: {
          toolkit: { slug: "github" },
          auth_config: { type: "use_composio_managed_auth", is_enabled_for_tool_router: true },
        },
      },
    ]);
    // No legacy v3.0 auth config create.
    expect(composio.calls.some((c) => c.path === "/api/v3/auth_configs")).toBe(false);
    const listing = await t.run((ctx) => ctx.db.get(id));
    expect(listing?.composio).toMatchObject({ authConfigId: "ac_new", toolRouterFlag: true });
  });

  test("health counts listings whose auth config may lack the flag, counts only", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const base = {
        userId: "user_admin",
        name: "X",
        author: "Composio",
        verified: true,
        mcpUrl: "https://backend.composio.dev/v3/mcp/x/mcp",
        authMode: "none" as const,
        tools: [],
        enabled: true,
        status: "approved" as const,
        createdAt: 1,
        updatedAt: 1,
      };
      await ctx.db.insert("integrations", {
        ...base,
        composio: { slug: "gmail", authConfigId: "ac_old", mcpServerId: "m1" },
      });
      await ctx.db.insert("integrations", {
        ...base,
        composio: { slug: "slack", authConfigId: "ac_old2", mcpServerId: "m2", noAuth: false },
      });
      await ctx.db.insert("integrations", {
        ...base,
        composio: { slug: "github", authConfigId: "ac_new", mcpServerId: "m3", toolRouterFlag: true },
      });
      // Not a Composio listing.
      await ctx.db.insert("integrations", base);
    });
    const health = await t.query(internal.connectors.migrate.listingAuthConfigHealth, {});
    expect(health).toEqual({ composioListings: 3, flagged: 1, mayLackFlag: 2, truncated: false });
    expect(composio.calls).toEqual([]);
  });
});
