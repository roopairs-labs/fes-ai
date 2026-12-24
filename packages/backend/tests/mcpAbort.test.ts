import { afterEach, describe, expect, test } from "bun:test";

import { createApprovalGate } from "../convex/agentKit/policy";
import {
  createMcpGatewayTools,
  mcpCallTool,
  MCP_CALL_TOOL_NAME,
  MCP_CANCELLED_TOOL_RESULT,
  McpAbortedError,
  type McpServerConfig,
} from "../convex/inference/mcp";

/* A stopped turn (or one whose access ended) aborts the turn's signal. The
   MCP client carries that signal on every request, so a tools/call already
   in flight is cancelled instead of being waited out. */

const URL_ = "https://records.example.com/mcp";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** A server whose tools/call never answers on its own: it only ends when
 *  the request's signal aborts. `onCall` fires as tools/call arrives. */
function hangingServer(onCall: () => void) {
  const seen: { method: string; aborted: () => boolean }[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    const signal = init?.signal ?? undefined;
    seen.push({ method: body.method ?? "", aborted: () => signal?.aborted === true });
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({});
    if (body.method === "tools/list") {
      return reply({ tools: [{ name: "delete_record" }, { name: "list_records", annotations: { readOnlyHint: true } }] });
    }
    if (body.method === "tools/call") {
      // The stop lands a moment after the request is on the wire.
      setTimeout(onCall, 20);
      return await new Promise<Response>((_resolve, reject) => {
        if (!signal) return; // would hang: the test times out
        const fail = () => reject(new DOMException("aborted", "AbortError"));
        if (signal.aborted) fail();
        else signal.addEventListener("abort", fail, { once: true });
      });
    }
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  return seen;
}

describe("cancelling MCP calls in flight", () => {
  test("mcpCallTool rejects as cancelled when its signal aborts mid tools/call", async () => {
    const turn = new AbortController();
    const seen = hangingServer(() => turn.abort());
    const started = Date.now();
    await expect(
      mcpCallTool(URL_, [], "list_records", {}, { signal: turn.signal }),
    ).rejects.toBeInstanceOf(McpAbortedError);
    // Cancelled, not waited out to the 8 s request timeout.
    expect(Date.now() - started).toBeLessThan(2_000);
    const call = seen.find((s) => s.method === "tools/call");
    expect(call?.aborted()).toBe(true);
  });

  test("an already-aborted signal sends nothing", async () => {
    const turn = new AbortController();
    turn.abort();
    const seen = hangingServer(() => {});
    await expect(
      mcpCallTool(URL_, [], "list_records", {}, { signal: turn.signal }),
    ).rejects.toBeInstanceOf(McpAbortedError);
    expect(seen).toEqual([]);
  });

  test("the gateway cancels an approved call in flight: outcome unknown, no server error", async () => {
    const turn = new AbortController();
    hangingServer(() => turn.abort());
    const outcomes: { ok: boolean; delivery?: string }[] = [];
    const serverResults: { ok: boolean }[] = [];
    const server: McpServerConfig = {
      id: "server_records",
      revision: "rev1",
      name: "Records",
      url: URL_,
      headers: [],
    };
    const { tools } = createMcpGatewayTools({
      resolveServers: async () => [server],
      signal: turn.signal,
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
      onServerResult: async ({ ok }) => {
        serverResults.push({ ok });
      },
    });
    const execute = tools[MCP_CALL_TOOL_NAME].execute as (
      input: { integration: string; tool: string; arguments?: string },
      options: { toolCallId: string; messages: unknown[] },
    ) => Promise<string>;
    const result = await execute(
      { integration: "Records", tool: "delete_record", arguments: "{\"id\":1}" },
      { toolCallId: "call_1", messages: [] },
    );
    expect(result).toBe(MCP_CANCELLED_TOOL_RESULT);
    // tools/call had left, so what the server did is unknown, never "cancelled".
    expect(outcomes).toEqual([{ ok: false, delivery: "unknown" }]);
    // A stop is not a connection failure: no error lands on the server row.
    expect(serverResults.filter((r) => !r.ok)).toEqual([]);
  });

  test("a turn stopped before the call left closes the approval as not sent", async () => {
    const turn = new AbortController();
    const seen = hangingServer(() => {});
    const outcomes: { ok: boolean; delivery?: string }[] = [];
    const server: McpServerConfig = {
      id: "server_records",
      revision: "rev1",
      name: "Records",
      url: URL_,
      headers: [],
    };
    const { tools } = createMcpGatewayTools({
      resolveServers: async () => [server],
      signal: turn.signal,
      authorize: async () => {
        // The stop lands while the approval is being consumed.
        turn.abort();
        return {
          allow: true,
          settle: async ({ ok, delivery }) => {
            outcomes.push({ ok, ...(delivery ? { delivery } : {}) });
          },
        };
      },
      onToolsListed: async () => {},
      onToolsListResult: async () => {},
      onToolResult: async () => {},
    });
    const execute = tools[MCP_CALL_TOOL_NAME].execute as (
      input: { integration: string; tool: string; arguments?: string },
      options: { toolCallId: string; messages: unknown[] },
    ) => Promise<string>;
    const result = await execute(
      { integration: "Records", tool: "delete_record" },
      { toolCallId: "call_1", messages: [] },
    );
    expect(result).toBe(MCP_CANCELLED_TOOL_RESULT);
    expect(outcomes).toEqual([{ ok: false, delivery: "not_sent" }]);
    expect(seen.map((s) => s.method)).not.toContain("tools/call");
  });
});
