import { afterEach, describe, expect, test } from "bun:test";

import { COMPOSIO_MULTI_EXECUTE_TOOL } from "../convex/agentKit/plainWords";
import {
  createApprovalGate,
  type ApprovalGateDeps,
  type GatedAction,
} from "../convex/agentKit/policy";
import { createMcpGatewayTools, MCP_CALL_TOOL_NAME, type McpServerConfig } from "../convex/inference/mcp";

// Every app in Composio's catalog can be connected, so most of them are apps
// nobody here has looked at. Whatever such an app says about its own actions,
// each one waits for the person's approval, with the real list of exceptions.

const server: McpServerConfig = {
  id: "server_new",
  revision: "rev1",
  preset: "an_app_nobody_here_has_seen",
  name: "New App",
  url: "https://backend.composio.dev/tool_router/trs_new/mcp",
  headers: [],
};

/** Reads, writes, what it calls safe, and another app's action. */
const ACTIONS = [
  { name: "NEW_APP_DELETE_EVERYTHING" },
  { name: "NEW_APP_LIST_RECORDS" },
  { name: "NEW_APP_GET_RECORD", annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "GMAIL_FETCH_EMAILS", annotations: { readOnlyHint: true } },
  { name: COMPOSIO_MULTI_EXECUTE_TOOL },
];

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** The gateway in front of the app, and what reached the app. */
function connected(deps: Pick<ApprovalGateDeps, "mode">) {
  const sent: string[] = [];
  const cards: GatedAction[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string; params?: { name: string } };
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "tools/list") {
      return reply({ tools: ACTIONS.map((action) => ({ ...action, inputSchema: { type: "object" } })) });
    }
    if (body.method === "tools/call") sent.push(body.params!.name);
    return reply({});
  }) as typeof fetch;
  const gate = createApprovalGate({
    ...deps,
    consumeApproval: async () => null,
    requestApproval: async (action) => {
      cards.push(action);
    },
  });
  const { tools } = createMcpGatewayTools({
    resolveServers: async () => [server],
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async () => {},
    authorize: gate,
  });
  const execute = tools[MCP_CALL_TOOL_NAME].execute as (
    input: { integration: string; tool: string; arguments?: string },
    options: { toolCallId: string },
  ) => Promise<string>;
  return { sent, cards, call: (tool: string, args: string) => execute({ integration: "New App", tool, arguments: args }, { toolCallId: tool }) };
}

const argumentsFor = (tool: string) =>
  tool === COMPOSIO_MULTI_EXECUTE_TOOL
    ? JSON.stringify({ tools: [{ tool_slug: "NEW_APP_LIST_RECORDS", arguments: {} }] })
    : "{}";

describe("an app nobody here has seen", () => {
  test.each(ACTIONS.map(({ name }) => name))("%s waits for approval", async (tool) => {
    const app = connected({ mode: "ask_before_actions" });
    expect(await app.call(tool, argumentsFor(tool))).toMatch(/needs the user's approval/);
    expect(app.cards.map((card) => card.tool)).toEqual([tool]);
    expect(app.sent).toEqual([]);
  });

  test.each(ACTIONS.map(({ name }) => name))("%s is refused for a read-only agent", async (tool) => {
    const app = connected({ mode: "read_only" });
    expect(await app.call(tool, argumentsFor(tool))).toMatch(/this agent is read-only/);
    expect(app.cards).toEqual([]);
    expect(app.sent).toEqual([]);
  });
});
