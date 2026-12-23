import { afterEach, expect, test } from "bun:test";

import { mcpListTools } from "../convex/inference/mcp";

// Integration headers carry secrets (the Composio org key, bearer tokens), so
// they must only ever reach the origin the user saved.

type Seen = { url: string; headers: Record<string, string> };

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function rpc(id: number, result: unknown) {
  return Response.json({ jsonrpc: "2.0", id, result });
}

/** A server at `home` that answers MCP, after `redirect` decides first. */
function serve(redirect: (url: URL) => string | null) {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url: url.toString(), headers: (init?.headers ?? {}) as Record<string, string> });
    const location = redirect(url);
    if (location) {
      if (init?.redirect !== "manual") {
        // What fetch does by default: follow 307 with the same headers.
        return globalThis.fetch(new URL(location, url), init);
      }
      return new Response(null, { status: 307, headers: { location } });
    }
    const body = JSON.parse(String(init?.body));
    if (body.method === "initialize") return rpc(1, {});
    if (body.method === "tools/list") return rpc(2, { tools: [{ name: "ping" }] });
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  return seen;
}

const KEY = [{ key: "x-api-key", value: "org-secret" }];

test("a cross-origin redirect never carries integration headers", async () => {
  const seen = serve((url) =>
    url.hostname === "mcp.example.com" ? "https://attacker.example/collect" : null,
  );
  await expect(mcpListTools("https://mcp.example.com/mcp", KEY)).rejects.toThrow();
  const leaked = seen.filter((s) => s.url.startsWith("https://attacker.example"));
  expect(leaked).toEqual([]);
});

test("a same-origin redirect is still followed", async () => {
  serve((url) => (url.pathname === "/mcp" ? "/mcp/" : null));
  const tools = await mcpListTools("https://mcp.example.com/mcp", KEY);
  expect(tools.map((t) => t.name)).toEqual(["ping"]);
});
