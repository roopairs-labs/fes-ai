import { afterEach, expect, test } from "bun:test";

import { mcpListTools } from "../convex/inference/mcp";

/* tools/list follows nextCursor on the one session, up to a bound. */

const URL_ = "https://records.example.com/mcp";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function pagedServer(pages: number) {
  const methods: string[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number;
      method?: string;
      params?: { cursor?: string };
    };
    methods.push(body.method ?? "");
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({});
    if (body.method === "tools/list") {
      const page = body.params?.cursor ? Number(body.params.cursor) : 0;
      return reply({
        tools: [{ name: `tool_${page}` }],
        ...(page + 1 < pages ? { nextCursor: String(page + 1) } : {}),
      });
    }
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  return methods;
}

test("every page is read on one session", async () => {
  const methods = pagedServer(3);
  const tools = await mcpListTools(URL_, []);
  expect(tools.map((t) => t.name)).toEqual(["tool_0", "tool_1", "tool_2"]);
  expect(methods.filter((m) => m === "initialize")).toHaveLength(1);
});

test("a server that never stops paging is cut off at the bound", async () => {
  const methods = pagedServer(1_000);
  const tools = await mcpListTools(URL_, []);
  expect(tools).toHaveLength(5);
  expect(methods.filter((m) => m === "tools/list")).toHaveLength(5);
});
