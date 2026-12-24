import { afterEach, describe, expect, test } from "bun:test";

import { createApprovalGate } from "../convex/agentKit/policy";
import {
  createMcpGatewayTools,
  mcpCallTool,
  McpDeliveryUnknownError,
  MCP_CALL_TOOL_NAME,
  type McpServerConfig,
} from "../convex/inference/mcp";

/* Once a tools/call request has been handed to fetch, the server may have
   acted. A transport error or deadline after that point, or an answer with
   no JSON-RPC response in it, records the approved call as outcome
   "unknown", never as a plain failure (which would invite a retry). So does
   an HTTP 5xx: a gateway's 502/503/504 can come after the server ran the
   call. A server that answers with a 4xx or a JSON-RPC error is a plain
   failure. */

const URL_ = "https://records.example.com/mcp";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function serve(onCall: () => Promise<Response>) {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({});
    if (body.method === "tools/list") return reply({ tools: [{ name: "delete_record" }] });
    if (body.method === "tools/call") return await onCall();
    return new Response(null, { status: 202 });
  }) as typeof fetch;
}

const server: McpServerConfig = { id: "s1", revision: "r1", name: "Records", url: URL_, headers: [] };

async function runApproved() {
  const outcomes: { ok: boolean; delivery?: string }[] = [];
  const { tools } = createMcpGatewayTools({
    resolveServers: async () => [server],
    authorize: createApprovalGate({
      mode: "ask_before_actions",
      consumeApproval: async () => "approval_1",
      requestApproval: async () => {},
      recordOutcome: async (_id, ok, detail) => {
        outcomes.push({ ok, ...(detail ? { delivery: detail.delivery } : {}) });
      },
    }),
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async () => {},
  });
  const execute = tools[MCP_CALL_TOOL_NAME].execute as (
    input: { integration: string; tool: string; arguments?: string },
    options: { toolCallId: string; messages: unknown[] },
  ) => Promise<string>;
  const text = await execute(
    { integration: "Records", tool: "delete_record", arguments: "{\"id\":1}" },
    { toolCallId: "call_1", messages: [] },
  );
  return { text, outcomes };
}

describe("delivery after dispatch", () => {
  test("a transport error after tools/call left: outcome unknown", async () => {
    serve(async () => {
      throw new TypeError("network connection lost");
    });
    const { outcomes } = await runApproved();
    expect(outcomes).toEqual([{ ok: false, delivery: "unknown" }]);
  });

  test("an answer with no JSON-RPC response is an error, outcome unknown", async () => {
    serve(async () => new Response("", { status: 200 }));
    await expect(mcpCallTool(URL_, [], "delete_record", {})).rejects.toThrow();
    const { outcomes } = await runApproved();
    expect(outcomes).toEqual([{ ok: false, delivery: "unknown" }]);
  });

  for (const status of [500, 502, 503, 504]) {
    test(`an HTTP ${status} after tools/call left: outcome unknown, not answered`, async () => {
      serve(async () => new Response("upstream timed out", { status }));
      await expect(mcpCallTool(URL_, [], "delete_record", {})).rejects.toBeInstanceOf(
        McpDeliveryUnknownError,
      );
      const { text, outcomes } = await runApproved();
      expect(outcomes).toEqual([{ ok: false, delivery: "unknown" }]);
      expect(text).toMatch(/outcome may be unknown/i);
    });
  }

  test("an HTTP 5xx before tools/call (on initialize) is a plain failure: nothing was sent", async () => {
    let listed = 0;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
      if (body.method === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "delete_record" }] } });
      }
      if (body.method === "initialize" && listed++ > 0) return new Response("down", { status: 503 });
      if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
      return new Response(null, { status: 202 });
    }) as typeof fetch;
    const { outcomes } = await runApproved();
    expect(outcomes).toEqual([{ ok: false }]);
  });

  test("an HTTP 4xx answer is a plain failure", async () => {
    serve(async () => new Response("forbidden", { status: 403 }));
    const { outcomes } = await runApproved();
    expect(outcomes).toEqual([{ ok: false }]);
  });

  test("an HTTP error answer is a plain failure", async () => {
    serve(async () => new Response("bad request", { status: 400 }));
    const { outcomes } = await runApproved();
    expect(outcomes).toEqual([{ ok: false }]);
  });

  test("a JSON-RPC error answer is a plain failure", async () => {
    serve(async () => Response.json({ jsonrpc: "2.0", id: 3, error: { code: -32602, message: "bad id" } }));
    const { outcomes } = await runApproved();
    expect(outcomes).toEqual([{ ok: false }]);
  });
});
