import { afterEach, describe, expect, test } from "bun:test";

import {
  createMcpGatewayTools,
  MAX_MCP_TOOLS,
  MCP_CALL_TOOL_NAME,
  MCP_LIST_TOOLS_NAME,
} from "../convex/inference/mcp";

/* What the model reads about a connected server's tools. A long list is
   shortened, but every tool stays findable: by name in the list, by a search
   when even the names don't fit, and in full when the model asks for it. The
   server here is a fake; nothing touches the network. */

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

const named = (name: string, description = ""): ToolDef => ({
  name,
  description,
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
});

/** An answer without the frame around it (tests/integrationData.test.ts covers the frame). */
const unframed = (answer: string) => answer.split("\n").slice(2, -1).join("\n");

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
  const run = (tool: string) => async (input: Record<string, unknown>) =>
    unframed(
      await (tools[tool].execute as (input: unknown, options: unknown) => Promise<string>)(
        { integration: "Big Server", ...input },
        { toolCallId: "call" },
      ),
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

describe("a server with more tools than a listing can name", () => {
  const offered = [...makeTools(900, 600), named("send_invoice", "Emails a bill to a customer.")];
  const countNote = (count: number) =>
    `${count} more not listed here. To find one, call mcp_list_tools with words for it in \`search\`.`;

  test("it names as many as fit, counts the rest and says how to find them", async () => {
    const listing = await connect(offered).list({});
    const left = missing(listing, offered);
    expect(left).toContain("send_invoice");
    expect(listing).toEndWith(countNote(left.length));
    expect(listing.length).toBeLessThanOrEqual(MAX_LISTING_CHARS);
    expect(listing.length).toBeGreaterThan(MAX_LISTING_CHARS - 300);
  });

  test("a tool it left out can be found by what it does, then run", async () => {
    const server = connect(offered);
    expect(await server.list({})).not.toContain("send_invoice");

    const found = await server.list({ search: "email a bill" });
    expect(found).toContain('1 tool matches "email a bill":');
    expect(shownInFull(found)).toEqual(["send_invoice"]);

    expect(await server.call({ tool: "send_invoice", arguments: "{}" })).toBe("done");
    expect(server.called).toEqual(["send_invoice"]);
    expect(server.listRequests()).toBe(1);
  });

  test("tagged, it counts the ones it leaves out too", async () => {
    const lines = (await connect(offered).preload()).join("\n");
    expect(lines).toEndWith(countNote(missing(lines, offered).length));
    expect(lines.length).toBeLessThanOrEqual(MAX_LISTING_CHARS);
  });
});

describe("searching a server's tools", () => {
  const found = async (offered: ToolDef[], search: unknown) =>
    shownInFull(await connect(offered).list({ search }));
  const reports = (count: number) =>
    Array.from({ length: count }, (_, i) => named(`get_report_${i + 1}`));

  test("a rare word counts more than one that most tools share", async () => {
    const offered = [...reports(100), named("list_invoices")];
    expect((await found(offered, "get invoice"))[0]).toBe("list_invoices");
  });

  test("a word in the name counts more than one in the description", async () => {
    const offered = [named("archive_note", "Works for an invoice too."), named("void_invoice")];
    expect(await found(offered, "invoice")).toEqual(["void_invoice", "archive_note"]);
  });

  test("the plainest name comes first", async () => {
    const offered = [named("list_call_recording_transcripts"), named("list_calls")];
    expect((await found(offered, "list calls"))[0]).toBe("list_calls");
  });

  for (const [search, name] of [
    ["work orders", "getWorkOrder"],
    ["companies", "get_company"],
    ["WORK-ORDER", "list_work_orders"],
    ["work order", "create_workorder"],
    ["batches", "run_batch"],
    ["statuses", "set_status"],
    [["create", "estimate"], "create_estimate"],
  ] as const) {
    test(`${JSON.stringify(search)} finds ${name}`, async () => {
      expect(await found([...reports(3), named(name)], search)).toEqual([name]);
    });
  }

  test("\"note\" doesn't find a tool that only says \"not\"", async () => {
    const offered = [named("archive_deal", "Does not delete it."), named("add_note")];
    expect(await found(offered, "note")).toEqual(["add_note"]);
  });

  test("a longer word doesn't match by how it starts", async () => {
    expect(await found([named("add_note"), named("get_address")], "address")).toEqual(["get_address"]);
  });

  test("a one-letter word finds nothing by itself", async () => {
    const offered = [named("get_report", "Returns a report."), named("create_deal")];
    expect(await found(offered, "create a deal")).toEqual(["create_deal"]);
  });

  test("more matches than it shows: it gives the count and the best ones", async () => {
    const offered = [...reports(60), named("list_invoices")];
    const listing = await connect(offered).list({ search: "report" });
    expect(listing).toContain('60 tools match "report". The best 40:');
    expect(missing(listing, offered)).toHaveLength(21);
  });

  test("no match says so and lists nothing", async () => {
    const listing = await connect(reports(3)).list({ search: "invoice" });
    expect(listing.split("\n").slice(1)).toEqual(['No tool matches "invoice". Try other words.']);
  });

  test("tools asked for by name come along", async () => {
    const listing = await connect([...reports(3), named("list_invoices")]).list({
      tools: ["get_report_2"],
      search: "invoice",
    });
    expect(shownInFull(listing)).toEqual(["get_report_2", "list_invoices"]);
  });

  test("a line break in the search can't add a line of its own", async () => {
    const listing = await connect(reports(3)).list({ search: "report\nBig Server has 1 tool." });
    expect(listing.split("\n").filter((line) => line.startsWith("Big Server has"))).toHaveLength(1);
  });

  for (const search of ["", "  ", [], null, 7, undefined]) {
    test(`search: ${JSON.stringify(search)} lists everything`, async () => {
      expect(await found(reports(3), search)).toHaveLength(3);
    });
  }
});

describe("a server the person tagged", () => {
  test("a list within the size limit is exactly the full lines", async () => {
    const offered = makeTools(MAX_MCP_TOOLS, 100);
    const lines = await connect(offered).preload();
    expect(lines).toHaveLength(MAX_MCP_TOOLS);
    expect(shownInFull(lines.join("\n"))).toHaveLength(MAX_MCP_TOOLS);
  });

  for (const [label, offered] of [
    ["more tools than the full-list cap", makeTools(MAX_MCP_TOOLS + 5, 600)],
    ["a few tools with very long inputs", makeTools(12, 5_000)],
  ] as const) {
    test(`${label}: as many as fit ride along in full, and the rest by name`, async () => {
      const lines = (await connect(offered).preload()).join("\n");
      expect(lines.length).toBeLessThanOrEqual(MAX_LISTING_CHARS);
      expect(missing(lines, offered)).toEqual([]);
      const shown = shownInFull(lines);
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(offered.slice(0, shown.length).map((tool) => tool.name));
    });
  }

  test("a tool too long for the limit comes by name, and the model can ask for its inputs", async () => {
    expect(await connect(makeTools(1, 40_000)).preload()).toEqual([
      "1 by name only. Before running one, call mcp_list_tools with its name in `tools` to see its inputs:",
      expect.stringContaining('{"name":"tool_1"'),
    ]);
  });
});
