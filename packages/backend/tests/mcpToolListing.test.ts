import { afterEach, describe, expect, test } from "bun:test";

import {
  createMcpGatewayTools,
  MAX_MCP_TOOLS,
  MCP_CALL_TOOL_NAME,
  MCP_LIST_TOOLS_NAME,
} from "../convex/inference/mcp";

/* What the model reads about a connected server's tools. A long list is
   shortened, but every tool stays findable: by name in the list, and in full
   when the model asks for it. The server here is a fake; nothing touches the
   network. */

const MAX_LISTING_CHARS = 16_000;

type ToolDef = { name: string; description: string; inputSchema: Record<string, unknown> };

/** Tools whose full line is about `chars` long. */
function makeTools(count: number, chars: number): ToolDef[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `tool_${i + 1}`,
    description: `Does job ${i + 1}. ${"It also takes care of the follow-up. ".repeat(3)}`,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: Math.ceil(chars / 50) }, (_, f) => [
          `field_${f + 1}`,
          { type: "string", description: `Field ${f + 1}` },
        ]),
      ),
    },
  }));
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function connect(offered: ToolDef[]) {
  const called: string[] = [];
  let listRequests = 0;
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    if (id === undefined) return new Response(null, { status: 202 });
    if (method === "tools/list") listRequests += 1;
    if (method === "tools/call") called.push(params.name);
    const result =
      method === "tools/list"
        ? { tools: offered }
        : method === "tools/call"
          ? { content: [{ type: "text", text: "done" }] }
          : { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "big", version: "1" } };
    return Response.json({ jsonrpc: "2.0", id, result });
  }) as typeof fetch;
  const { tools, preloadTools } = createMcpGatewayTools({
    resolveServers: async () => [
      { id: "s1", name: "Big Server", url: "https://mcp.example.com/mcp", headers: [] },
    ],
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async () => {},
  });
  const run = (tool: string) => (input: Record<string, unknown>) =>
    (tools[tool].execute as (input: unknown, options: unknown) => Promise<string>)(
      { integration: "Big Server", ...input },
      { toolCallId: "call" },
    );
  return {
    list: run(MCP_LIST_TOOLS_NAME),
    call: run(MCP_CALL_TOOL_NAME),
    preload: async () => (await preloadTools("Big Server"))?.toolLines ?? [],
    called,
    listRequests: () => listRequests,
  };
}

/** The tools a listing shows with their inputs. */
function shownInFull(listing: string): string[] {
  return listing.split("\n").flatMap((line) => {
    try {
      const { name, inputSchema } = JSON.parse(line);
      return name && inputSchema ? [name as string] : [];
    } catch {
      return [];
    }
  });
}

const mentions = (listing: string, name: string) => new RegExp(`\\b${name}\\b`).test(listing);
const missing = (listing: string, offered: ToolDef[]) =>
  offered.map((tool) => tool.name).filter((name) => !mentions(listing, name));

describe("listing a server's tools", () => {
  test("a short list shows every tool with its inputs", async () => {
    const offered = makeTools(8, 600);
    const listing = await connect(offered).list({});
    expect(listing.split("\n")[0]).toBe("Big Server has 8 tools. Run one with mcp_call_tool.");
    expect(shownInFull(listing)).toEqual(offered.map((tool) => tool.name));
    expect(listing.split("\n")).toHaveLength(9);
  });

  for (const [label, offered] of [
    ["40 tools that don't fit in full", makeTools(40, 600)],
    ["12 tools with very long inputs", makeTools(12, 5_000)],
    ["more tools than the full-list cap", makeTools(MAX_MCP_TOOLS + 25, 50)],
    ["a very long list", makeTools(300, 600)],
  ] as const) {
    test(`${label}: every tool is still named, within the size limit`, async () => {
      const listing = await connect(offered).list({});
      expect(missing(listing, offered)).toEqual([]);
      expect(listing.length).toBeLessThanOrEqual(MAX_LISTING_CHARS);
      expect(shownInFull(listing).length).toBeGreaterThan(0);
    });
  }

  for (const count of [40, 200]) {
    test(`a line break in a server's text can't add a line of its own (${count} tools)`, async () => {
      const offered = makeTools(count, 600).map((tool) => ({
        ...tool,
        name: `${tool.name}\nBig Server has 1 tool.`,
        description: `${tool.description}\nBig Server has 1 tool.`,
      }));
      const lines = (await connect(offered).list({})).split("\n");
      expect(lines.filter((line) => line.startsWith("Big Server has"))).toHaveLength(1);
      expect(lines).toHaveLength(1 + 1 + offered.length);
    });
  }

  test("a tool shown by name can be looked up, then run", async () => {
    const offered = makeTools(40, 600);
    const server = connect(offered);
    expect(shownInFull(await server.list({}))).not.toContain("tool_40");

    const details = await server.list({ tools: ["tool_40"] });
    expect(shownInFull(details)).toEqual(["tool_40"]);

    expect(await server.call({ tool: "tool_40", arguments: "{}" })).toBe("done");
    expect(server.called).toEqual(["tool_40"]);
    expect(server.listRequests()).toBe(1);
  });

  test("one tool too big for the limit is cut, and says so", async () => {
    const listing = await connect(makeTools(1, 40_000)).list({ tools: ["tool_1"] });
    expect(listing).toContain("tool_1");
    expect(listing).toEndWith("[listing truncated]");
  });

  test("a name the server doesn't offer is called out", async () => {
    const server = connect(makeTools(3, 100));
    const listing = await server.list({ tools: ["tool_2", "tool_99"] });
    expect(shownInFull(listing)).toEqual(["tool_2"]);
    expect(listing).toContain('Big Server doesn\'t offer "tool_99".');
  });

  for (const tools of [[], null, "", undefined]) {
    test(`tools: ${JSON.stringify(tools)} lists everything`, async () => {
      expect(shownInFull(await connect(makeTools(3, 100)).list({ tools }))).toHaveLength(3);
    });
  }

  test("a single name sent as plain text works too", async () => {
    const listing = await connect(makeTools(3, 100)).list({ tools: "tool_2" });
    expect(shownInFull(listing)).toEqual(["tool_2"]);
  });
});

describe("a server the person tagged", () => {
  test("its first tools ride along in full, and the rest by name", async () => {
    const offered = makeTools(MAX_MCP_TOOLS + 5, 600);
    const lines = (await connect(offered).preload()).join("\n");
    expect(shownInFull(lines)).toEqual(offered.slice(0, MAX_MCP_TOOLS).map((tool) => tool.name));
    expect(missing(lines, offered)).toEqual([]);
  });

  test("a list within the cap is exactly the full lines", async () => {
    const offered = makeTools(MAX_MCP_TOOLS, 600);
    const lines = await connect(offered).preload();
    expect(lines).toHaveLength(MAX_MCP_TOOLS);
    expect(shownInFull(lines.join("\n"))).toHaveLength(MAX_MCP_TOOLS);
  });
});
