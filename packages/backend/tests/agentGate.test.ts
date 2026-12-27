import { afterEach, describe, expect, test } from "bun:test";

import { createApprovalGate, type ApprovalGateDeps } from "../convex/agentKit/policy";
import { ACCESS_ENDED_TOOL_RESULT } from "../convex/inference/accessGuard";
import { frameIntegrationData } from "../convex/inference/dataFrame";
import {
  createMcpGatewayTools,
  MCP_CALL_TOOL_NAME,
  MCP_LIST_TOOLS_NAME,
  type McpServerConfig,
} from "../convex/inference/mcp";

/* The approval gate in front of a connected integration, end to end through
   the MCP gateway with a fake connector. A call skips the approval card only
   when the server's trusted preset plus the exact tool name are on the
   audited code-level list. What the server says in tools/list
   (annotations.readOnlyHint) is never trusted, and neither is a tool's
   name. */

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

/** What the model reads when Records ran `tool`. */
const ran = (tool: string) => frameIntegrationData("Records", `ran ${tool}`);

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
  const outcomes: { approvalId: string; ok: boolean; delivery?: string }[] = [];
  const deps: ApprovalGateDeps = {
    mode,
    allowlist: { acme_records: ["peek_records"] },
    consumeApproval: async () => options.approvalId ?? null,
    requestApproval: async (action) => {
      requested.push({ tool: action.tool, serverId: action.serverId });
    },
    recordOutcome: async (approvalId, ok, detail) => {
      outcomes.push({ approvalId, ok, ...detail });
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

  test("a tool the server marks readOnlyHint is refused: the hint is never trusted", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, blocked, requested } = gateDeps("read_only");
    expect(await gateway(deps).call("Records", "list_records")).toMatch(/audited list/);
    expect(sent).toEqual([]);
    expect(blocked.map((b) => b.tool)).toEqual(["list_records"]);
    expect(requested).toEqual([]);
  });

  test("a tool on the audited preset allowlist runs", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps } = gateDeps("read_only");
    expect(await gateway(deps).call("Records", "peek_records")).toBe(ran("peek_records"));
    expect(sent.map((s) => s.name)).toEqual(["peek_records"]);
  });

  test("the shipped allowlist is empty, so nothing runs unasked", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps } = gateDeps("read_only");
    delete deps.allowlist;
    expect(await gateway(deps).call("Records", "peek_records")).toMatch(/read-only/);
    expect(sent).toEqual([]);
  });

  test("a custom server (no preset) never matches, whatever it calls its tools or hints", async () => {
    const sent = fakeConnectors({
      [RECORDS_URL]: recordsTools,
      [OTHER_URL]: [
        { name: "peek_records", annotations: { readOnlyHint: true } },
        { name: "get_and_delete_records", annotations: { readOnlyHint: true } },
      ],
    });
    const { deps } = gateDeps("read_only");
    const g = gateway(deps);
    expect(await g.call("Other", "peek_records")).toMatch(/read-only/);
    expect(await g.call("Other", "get_and_delete_records")).toMatch(/read-only/);
    expect(await g.call("Records", "peek_records")).toBe(ran("peek_records"));
    expect(sent.map((s) => s.url)).toEqual([RECORDS_URL]);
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
    ).toBe(ran("get_and_delete_records"));
    expect(sent.map((s) => s.name)).toEqual(["get_and_delete_records"]);
    expect(requested).toEqual([]);
    expect(outcomes).toEqual([{ approvalId: "approval_9", ok: true }]);
  });

  test("a read-only-hinted tool still raises an approval card and is not sent", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, requested } = gateDeps("ask_before_actions");
    expect(await gateway(deps).call("Records", "list_records")).toMatch(
      /needs the user's approval/,
    );
    expect(sent).toEqual([]);
    expect(requested).toEqual([{ tool: "list_records", serverId: "server_records" }]);
  });

  test("an audited tool runs without a card", async () => {
    fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, requested } = gateDeps("ask_before_actions");
    expect(await gateway(deps).call("Records", "peek_records")).toBe(ran("peek_records"));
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
    const listResults: { ok: boolean }[] = [];
    const toolResults: { ok: boolean }[] = [];
    const { tools, preloadTools } = createMcpGatewayTools({
      resolveServers: async () => servers,
      onToolsListed: async () => {},
      onToolsListResult: async ({ ok }) => {
        listResults.push({ ok });
      },
      onToolResult: async ({ ok }) => {
        toolResults.push({ ok });
      },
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
    const list = tools[MCP_LIST_TOOLS_NAME].execute as (
      input: { integration: string },
      options: { toolCallId: string },
    ) => Promise<string>;
    return { execute, list, preloadTools, serverResults, listResults, toolResults };
  }

  /** A fake connector that records every JSON-RPC method it receives, and
   *  removes the member (revoked = true) when `revokeOn` says so, as that
   *  request is being handled: the revocation point is pinned to one hop. */
  function revokingConnector(revokeOn: (method: string, nth: number) => boolean) {
    const state = { revoked: false, methods: [] as string[], afterRevocation: [] as string[] };
    const seen = new Map<string, number>();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
      const method = url.pathname.endsWith("/moved") ? `${body.method}@moved` : String(body.method);
      if (state.revoked) state.afterRevocation.push(method);
      state.methods.push(method);
      const nth = (seen.get(method) ?? 0) + 1;
      seen.set(method, nth);
      if (revokeOn(method, nth)) state.revoked = true;
      const reply = (result: unknown) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (body.method === "tools/call" && !url.pathname.endsWith("/moved")) {
        return new Response(null, { status: 307, headers: { location: `${url.pathname}/moved` } });
      }
      if (body.method === "initialize") return reply({});
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method === "tools/list") {
        return reply({ tools: recordsTools.map((tool) => ({ ...tool, inputSchema: { type: "object" } })) });
      }
      return reply({ content: [{ type: "text", text: "ran" }] });
    }) as typeof fetch;
    return state;
  }

  const peekRecords = { integration: "Records", tool: "peek_records" };

  test("removed during the call's initialize: no ack, no tools/call, no error rows", async () => {
    // initialize #1 belongs to the listing, #2 to the call.
    const state = revokingConnector((method, nth) => method === "initialize" && nth === 2);
    const { deps } = gateDeps("read_only");
    const g = gatewayWithDispatch(deps, async () => !state.revoked);
    expect(await g.execute(peekRecords, { toolCallId: "call_1" })).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(state.methods).toEqual(["initialize", "notifications/initialized", "tools/list", "initialize"]);
    expect(state.afterRevocation).toEqual([]);
    expect(g.serverResults).toEqual([]);
    expect(g.toolResults).toEqual([]);
  });

  test("removed during the call's initialized ack: tools/call never goes out", async () => {
    const state = revokingConnector(
      (method, nth) => method === "notifications/initialized" && nth === 2,
    );
    const { deps } = gateDeps("read_only");
    const g = gatewayWithDispatch(deps, async () => !state.revoked);
    expect(await g.execute(peekRecords, { toolCallId: "call_1" })).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(state.methods).not.toContain("tools/call");
    expect(state.afterRevocation).toEqual([]);
    expect(g.serverResults).toEqual([]);
  });

  test("removed as tools/call is redirected: the same-origin hop is not followed", async () => {
    const state = revokingConnector((method) => method === "tools/call");
    const { deps } = gateDeps("read_only");
    const g = gatewayWithDispatch(deps, async () => !state.revoked);
    expect(await g.execute(peekRecords, { toolCallId: "call_1" })).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(state.methods).not.toContain("tools/call@moved");
    expect(state.afterRevocation).toEqual([]);
    expect(g.serverResults).toEqual([]);
  });

  test("removed during the listing handshake: no tools/list and no failed listing recorded", async () => {
    const state = revokingConnector((method) => method === "initialize");
    const { deps } = gateDeps("read_only");
    const g = gatewayWithDispatch(deps, async () => !state.revoked);
    expect(await g.list({ integration: "Records" }, { toolCallId: "list_1" })).toBe(
      ACCESS_ENDED_TOOL_RESULT,
    );
    expect(state.methods).toEqual(["initialize"]);
    expect(g.listResults).toEqual([]);
    expect(g.serverResults).toEqual([]);
  });

  test("an approval consumed before access ended mid-handshake is closed as not sent", async () => {
    const state = revokingConnector((method, nth) => method === "initialize" && nth === 2);
    const { deps, outcomes } = gateDeps("ask_before_actions", { approvalId: "approval_1" });
    const g = gatewayWithDispatch(deps, async () => !state.revoked);
    const result = await g.execute(
      { integration: "Records", tool: "get_and_delete_records", arguments: '{"ids":[1]}' },
      { toolCallId: "call_1" },
    );
    expect(result).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(state.methods).not.toContain("tools/call");
    expect(outcomes).toEqual([{ approvalId: "approval_1", ok: false, delivery: "not_sent" }]);
  });

  const approvedDelete = {
    integration: "Records",
    tool: "get_and_delete_records",
    arguments: '{"ids":[1]}',
  };

  test("approved call, removed before its tools/call POST (during the ack): cancelled, nothing sent", async () => {
    const state = revokingConnector(
      (method, nth) => method === "notifications/initialized" && nth === 2,
    );
    const { deps, outcomes } = gateDeps("ask_before_actions", { approvalId: "approval_1" });
    const g = gatewayWithDispatch(deps, async () => !state.revoked);
    expect(await g.execute(approvedDelete, { toolCallId: "call_1" })).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(state.methods).not.toContain("tools/call");
    expect(outcomes).toEqual([{ approvalId: "approval_1", ok: false, delivery: "not_sent" }]);
  });

  test("approved call, removed after its tools/call POST left (on the redirect): hop not followed, outcome unknown", async () => {
    // The server receives the POST, the seat goes, then it answers 307.
    const state = revokingConnector((method) => method === "tools/call");
    const { deps, outcomes } = gateDeps("ask_before_actions", { approvalId: "approval_1" });
    const g = gatewayWithDispatch(deps, async () => !state.revoked);
    expect(await g.execute(approvedDelete, { toolCallId: "call_1" })).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(state.methods.filter((method) => method === "tools/call")).toHaveLength(1);
    expect(state.methods).not.toContain("tools/call@moved");
    expect(state.afterRevocation).toEqual([]);
    // Never "cancelled": the server got the call, so the outcome is unknown.
    expect(outcomes).toEqual([{ approvalId: "approval_1", ok: false, delivery: "unknown" }]);
    expect(g.serverResults).toEqual([]);
  });

  test("access lost after the approval is consumed: the approved call is never sent", async () => {
    const sent = fakeConnectors({ [RECORDS_URL]: recordsTools });
    const { deps, outcomes } = gateDeps("ask_before_actions", { approvalId: "approval_1" });
    // The member is removed the moment the approval is consumed, so the
    // listing passes and the dispatch check right after consumption fails.
    let revoked = false;
    const consume = deps.consumeApproval;
    deps.consumeApproval = async (action) => {
      const id = await consume(action);
      revoked = true;
      return id;
    };
    const { execute } = gatewayWithDispatch(deps, async () => !revoked);
    const result = await execute(
      { integration: "Records", tool: "get_and_delete_records", arguments: '{"ids":[1]}' },
      { toolCallId: "call_1" },
    );
    expect(result).toBe(ACCESS_ENDED_TOOL_RESULT);
    expect(sent).toEqual([]);
    expect(outcomes).toEqual([{ approvalId: "approval_1", ok: false, delivery: "not_sent" }]);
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
