import { afterEach, describe, expect, test } from "bun:test";

import { createApprovalGate } from "../convex/agentKit/policy";
import {
  createMcpGatewayTools,
  MAX_MCP_BODY_BYTES,
  mcpCallTool,
  McpDeliveryUnknownError,
  mcpListTools,
  MCP_CALL_TOOL_NAME,
  type McpServerConfig,
} from "../convex/inference/mcp";
import { McpFailureError } from "../convex/inference/mcpDiagnostics";
import { readTextCapped, ResponseTooLargeError } from "../convex/inference/urlSafety";

/* No MCP answer is buffered past MAX_MCP_BODY_BYTES, JSON or SSE, whether
   the server declares the size up front or just keeps streaming. A listing
   or handshake that's too big fails plainly; a tools/call that's too big was
   already sent, so its outcome is unknown, never "not sent". */

const URL_ = "https://records.example.com/mcp";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const CHUNK = new Uint8Array(256 * 1024).fill(0x61);

/** A body that streams past the cap with no content-length. Records whether
 *  the reader cancelled it. */
function endlessBody(state: { cancelled: boolean; pulled: number }) {
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled += CHUNK.byteLength;
      controller.enqueue(CHUNK);
    },
    cancel() {
      state.cancelled = true;
    },
  });
}

type Shape = "declared-json" | "streamed-json" | "streamed-sse";

function hugeResponse(shape: Shape, state = { cancelled: false, pulled: 0 }): Response {
  if (shape === "declared-json") {
    return new Response("{}", {
      headers: {
        "content-type": "application/json",
        "content-length": String(MAX_MCP_BODY_BYTES + 1),
      },
    });
  }
  return new Response(endlessBody(state), {
    headers: {
      "content-type": shape === "streamed-sse" ? "text/event-stream" : "application/json",
    },
  });
}

function serve(huge: { method: string; shape: Shape; state?: { cancelled: boolean; pulled: number } }) {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === huge.method) return hugeResponse(huge.shape, huge.state);
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({});
    if (body.method === "tools/list") return reply({ tools: [{ name: "delete_record" }] });
    if (body.method === "tools/call") return reply({ content: [{ type: "text", text: "ok" }] });
    return new Response(null, { status: 202 });
  }) as typeof fetch;
}

const SHAPES: Shape[] = ["declared-json", "streamed-json", "streamed-sse"];

describe("readTextCapped", () => {
  test("reads a body under the cap", async () => {
    expect(await readTextCapped(new Response("hello"), 10)).toBe("hello");
  });
  test("refuses a declared length over the cap without reading", async () => {
    const res = new Response("x", { headers: { "content-length": "11" } });
    await expect(readTextCapped(res, 10)).rejects.toBeInstanceOf(ResponseTooLargeError);
  });
  test("stops and cancels a stream that passes the cap", async () => {
    const state = { cancelled: false, pulled: 0 };
    await expect(
      readTextCapped(new Response(endlessBody(state)), 1024 * 1024),
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(1024 * 1024 + 2 * CHUNK.byteLength);
  });
});

describe("handshake and listing fail plainly", () => {
  for (const method of ["initialize", "tools/list"]) {
    for (const shape of SHAPES) {
      test(`${method}, ${shape}`, async () => {
        const state = { cancelled: false, pulled: 0 };
        serve({ method, shape, state });
        const error = await mcpListTools(URL_, []).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(McpFailureError);
        expect(error).not.toBeInstanceOf(McpDeliveryUnknownError);
        expect((error as McpFailureError).diagnostic.code).toBe("RESPONSE_TOO_LARGE");
        expect(state.pulled).toBeLessThanOrEqual(MAX_MCP_BODY_BYTES + 2 * CHUNK.byteLength);
      });
    }
  }
});

describe("tools/call after dispatch: outcome unknown", () => {
  for (const shape of SHAPES) {
    test(shape, async () => {
      serve({ method: "tools/call", shape });
      const error = await mcpCallTool(URL_, [], "delete_record", {}).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(McpDeliveryUnknownError);
      expect((error as McpFailureError).diagnostic.code).toBe("RESPONSE_TOO_LARGE");
    });
  }

  test("an approved call records delivery unknown and tells the model not to retry", async () => {
    serve({ method: "tools/call", shape: "streamed-sse" });
    const server: McpServerConfig = { id: "s1", revision: "r1", name: "Records", url: URL_, headers: [] };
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
    expect(outcomes).toEqual([{ ok: false, delivery: "unknown" }]);
    expect(text).toMatch(/Do not run it again/);
  });

  test("an answer under the cap still works", async () => {
    serve({ method: "none", shape: "streamed-json" });
    const result = await mcpCallTool(URL_, [], "delete_record", {});
    expect(result.text).toBe("ok");
  });
});
