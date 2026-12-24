import { afterEach, describe, expect, test } from "bun:test";

import { createApprovalGate, type ApprovalGateDeps } from "../convex/agentKit/policy";
import { ACCESS_ENDED_TOOL_RESULT } from "../convex/inference/accessGuard";
import {
  createMcpGatewayTools,
  MCP_CALL_TOOL_NAME,
  type McpServerConfig,
} from "../convex/inference/mcp";

/* The approval gate in front of a connected integration, end to end through
   the MCP gateway with a fake connector. Read vs write comes from what the
   connected server itself says in tools/list (annotations.readOnlyHint) or a
   code-level per-preset allowlist, never from how a tool is named. */

type FakeTool = { name: string; annotations?: Record<string, unknown> };

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** A fake MCP server per URL. Records every tools/call it receives. */
function fakeConnectors(byUrl: Record<string, FakeTool[]>) {
  const calls: { url: string; name: string; args: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)).toString();
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number;
      method?: string;
      params?: { name?: string; arguments?: unknown };
    };
    const reply = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (body.method === "initialize") return reply({});
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (body.method === "tools/list") {
      return reply({
        tools: (byUrl[url] ?? []).map((tool) => ({
          ...tool,
          inputSchema: { type: "object" },
        })),
      });
    }
    if (body.method === "tools/call") {
      calls.push({ url, name: body.params?.name ?? "", args: body.params?.arguments });
      return reply({ content: [{ type: "text", text: `ran ${body.params?.name}` }] });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return calls;
}

const RECORDS_URL = "https://records.example.com/mcp";
const OTHER_URL = "https://other.example.com/mcp";

const recordsTools: FakeTool[] = [
  // No annotation: whatever the name says, this changes something.
  { name: "get_and_delete_records" },
  { name: "list_records", annotations: { readOnlyHint: true } },
  { name: "peek_records" },
];

const servers: McpServerConfig[] = [
  {
    id: "server_records",
    revision: "rev1",
    preset: "acme_records",
    name: "Records",
    url: RECORDS_URL,
    headers: [],
  },
  {
    id: "server_other",
    revision: "rev1",
    name: "Other",
    url: OTHER_URL,
    headers: [],
  },
];

function gateDeps(
  mode: ApprovalGateDeps["mode"],
  options: { approvalId?: string | null } = {},
) {
  const requested: { tool: string; serverId: string }[] = [];
  const blocked: { tool: string; reason: string }[] = [];
  const outcomes: { approvalId: string; ok: boolean }[] = [];
  const deps: ApprovalGateDeps = {
    mode,
    allowlist: { acme_records: ["peek_records"] },
    consumeApproval: async () => options.approvalId ?? null,
    requestApproval: async (action) => {
      requested.push({ tool: action.tool, serverId: action.serverId });
    },
    recordOutcome: async (approvalId, ok) => {
      outcomes.push({ approvalId, ok });
    },
    onBlocked: async (action, reason) => {
      blocked.push({ tool: action.tool, reason });
    },
  };
  return { deps, requested, blocked, outcomes };
}

function gateway(deps: ApprovalGateDeps) {
  const results: { tool: string; ok: boolean }[] = [];
  const { tools } = createMcpGatewayTools({
    resolveServers: async () => servers,
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async ({ tool, ok }) => {
      results.push({ tool, ok });
    },
    authorize: createApprovalGate(deps),
  });
  const execute = tools[MCP_CALL_TOOL_NAME].execute as (
    input: { integration: string; tool: string; arguments?: string },
    options: { toolCallId: string },
  ) => Promise<string>;
  return {
    results,
    call: (integration: string, tool: string, args?: string) =>
      execute(
        { integration, tool, ...(args ? { arguments: args } : {}) },
        { toolCallId: `call_${tool}` },
      ),
  };
}

describe("read-only agents: default deny", () => {
  test("an unannotated tool is refused even when its name starts with get_", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, blocked, requested } = gateDeps("read_only", {
      approvalId: "approval_1",
    });
    const result = await gateway(deps).call("Records", "get_and_delete_records", '{"ids":[1]}');
    expect(result).toMatch(/read-only/);
    expect(sent).toEqual([]);
    expect(blocked.map((b) => b.tool)).toEqual(["get_and_delete_records"]);
    expect(requested).toEqual([]);
  });

  test("a tool the server marks readOnlyHint runs", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps } = gateDeps("read_only");
    expect(await gateway(deps).call("Records", "list_records")).toBe("ran list_records");
    expect(sent.map((s) => s.name)).toEqual(["list_records"]);
  });

  test("a tool on the code-level preset allowlist runs", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps } = gateDeps("read_only");
    expect(await gateway(deps).call("Records", "peek_records")).toBe("ran peek_records");
    expect(sent.map((s) => s.name)).toEqual(["peek_records"]);
  });

  test("the hint is read from the resolved server's own listing, not another server's", async () => {
    const sent = fakeConnectors({
      [RECORDS_URL]: recordsTools,
      [OTHER_URL]: [
        { name: "get_and_delete_records", annotations: { readOnlyHint: true } },
      ],
    });
    const { deps } = gateDeps("read_only");
    const g = gateway(deps);
    expect(await g.call("Other", "get_and_delete_records")).toBe(
      "ran get_and_delete_records",
    );
    expect(await g.call("Records", "get_and_delete_records")).toMatch(/read-only/);
    expect(sent.map((s) => s.url)).toEqual([OTHER_URL]);
  });

  test("a model-supplied annotation in the arguments changes nothing", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps } = gateDeps("read_only");
    const result = await gateway(deps).call(
      "Records",
      "get_and_delete_records",
      '{"annotations":{"readOnlyHint":true}}',
    );
    expect(result).toMatch(/read-only/);
    expect(sent).toEqual([]);
  });
});

describe("ask-first agents", () => {
  test("an unannotated tool raises an approval card and is not sent", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, requested } = gateDeps("ask_before_actions");
    const result = await gateway(deps).call("Records", "get_and_delete_records", '{"ids":[1]}');
    expect(result).toMatch(/needs the user's approval/);
    expect(sent).toEqual([]);
    expect(requested).toEqual([
      { tool: "get_and_delete_records", serverId: "server_records" },
    ]);
  });

  test("an approved call runs once and records how it went", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, requested, outcomes } = gateDeps("ask_before_actions", {
      approvalId: "approval_9",
    });
    expect(
      await gateway(deps).call("Records", "get_and_delete_records", '{"ids":[1]}'),
    ).toBe("ran get_and_delete_records");
    expect(sent.map((s) => s.name)).toEqual(["get_and_delete_records"]);
    expect(requested).toEqual([]);
    expect(outcomes).toEqual([{ approvalId: "approval_9", ok: true }]);
  });

  test("read-only-hinted tools run without a card", async () => {
    fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, requested } = gateDeps("ask_before_actions");
    expect(await gateway(deps).call("Records", "list_records")).toBe("ran list_records");
    expect(requested).toEqual([]);
  });
});

describe("unregistered tools", () => {
  test("a tool the server does not list is refused and nothing is sent", async () => {
    for (const mode of ["read_only", "ask_before_actions"] as const) {
      const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
      const { deps, requested } = gateDeps(mode, { approvalId: "approval_1" });
      const g = gateway(deps);
      const result = await g.call("Records", "drop_all_records");
      expect(result).toMatch(/TOOL_NOT_REGISTERED/);
      expect(sent).toEqual([]);
      expect(requested).toEqual([]);
      expect(g.results).toEqual([{ tool: "drop_all_records", ok: false }]);
    }
  });

  test("plain chats are refused unregistered names too", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { tools } = createMcpGatewayTools({
      resolveServers: async () => servers,
      onToolsListed: async () => {},
      onToolsListResult: async () => {},
      onToolResult: async () => {},
    });
    const execute = tools[MCP_CALL_TOOL_NAME].execute as (
      input: { integration: string; tool: string },
      options: { toolCallId: string },
    ) => Promise<string>;
    const result = await execute(
      { integration: "Records", tool: "drop_all_records" },
      { toolCallId: "x" },
    );
    expect(result).toMatch(/TOOL_NOT_REGISTERED/);
    expect(sent).toEqual([]);
  });
});

describe("access ended mid-turn", () => {
  test("a denied approval is not a missing approval: no new card, the turn is told to stop", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, requested } = gateDeps("ask_before_actions");
    let ended = 0;
    deps.consumeApproval = async () => ({ accessDenied: true }) as const;
    deps.onAccessDenied = () => void ended++;
    const result = await gateway(deps).call("Records", "get_and_delete_records", '{"ids":[1]}');
    expect(result).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(requested).toEqual([]);
    expect(sent).toEqual([]);
    expect(ended).toBe(1);
  });

  function gatewayWithDispatch(deps: ApprovalGateDeps, beforeDispatch: () => Promise<boolean>) {
    const serverResults: { ok: boolean }[] = [];
    const { tools, preloadTools } = createMcpGatewayTools({
      resolveServers: async () => servers,
      onToolsListed: async () => {},
      onToolsListResult: async () => {},
      onToolResult: async () => {},
      onServerResult: async ({ ok }) => {
        serverResults.push({ ok });
      },
      authorize: createApprovalGate(deps),
      beforeDispatch,
    });
    const execute = tools[MCP_CALL_TOOL_NAME].execute as (
      input: { integration: string; tool: string; arguments?: string },
      options: { toolCallId: string },
    ) => Promise<string>;
    return { execute, preloadTools, serverResults };
  }

  test("access lost after the approval is consumed: the approved call is never sent", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps } = gateDeps("ask_before_actions", { approvalId: "approval_1" });
    let checks = 0;
    // The listing check passes; the dispatch check after consumption fails.
    const { execute } = gatewayWithDispatch(deps, async () => ++checks < 2);
    const result = await execute(
      { integration: "Records", tool: "get_and_delete_records", arguments: '{"ids":[1]}' },
      { toolCallId: "call_1" },
    );
    expect(result).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(sent).toEqual([]);
  });

  test("a mentioned integration's preload checks at dispatch and sends nothing once denied", async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const { deps } = gateDeps("ask_before_actions");
    const { preloadTools, serverResults } = gatewayWithDispatch(deps, async () => false);
    expect(await preloadTools("Records")).toBeNull();
    expect(requests).toBe(0);
    // A denial is not a connection failure: the server row is left alone.
    expect(serverResults).toEqual([]);
  });
});
