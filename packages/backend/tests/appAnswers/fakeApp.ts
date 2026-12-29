import { afterEach } from "bun:test";

import { createApprovalGate } from "../../convex/agentKit/policy";
import { READ_APP_ANSWER_NAME } from "../../convex/inference/appAnswers/notes";
import type { AnswerQuery } from "../../convex/inference/appAnswers/readKept";
import {
  createMcpGatewayTools,
  MCP_CALL_TOOL_NAME,
  type McpBeforeRequest,
  type McpCallOutcome,
} from "../../convex/inference/mcp";

/* An app that answers with whatever a test hands it, behind the chat's own
   gateway. Nothing touches the network. */

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Answer = { texts?: string[]; result?: Record<string, unknown>; body?: string };
export type Read = {
  /** What the app sent, as the model reads it. */
  block: string;
  /** What FES AI adds under it. */
  notes: string;
  /** The block's JSON, for a result of the read tool. */
  data: Record<string, unknown> & { rows?: Record<string, unknown>[]; totals?: Record<string, unknown>[] };
};

export function split(text: string): Read {
  const [block, ...after] = text.split("\n</integration_data>");
  const inner = block.split("\n").slice(2).join("\n");
  let data = {} as Read["data"];
  try {
    data = JSON.parse(inner) as Read["data"];
  } catch {
    // Not a result of the read tool.
  }
  return { block: inner, notes: after.join("\n</integration_data>").trim(), data };
}

export function connect(
  answers: (Answer | unknown[] | Record<string, unknown>)[],
  { approved = false, beforeDispatch }: { approved?: boolean; beforeDispatch?: McpBeforeRequest } = {},
) {
  /** Every request the app got for a tool. */
  const calls: unknown[] = [];
  const outcomes: McpCallOutcome[] = [];
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    if (id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "tools/list") return reply({ tools: [{ name: "list_orders", inputSchema: { type: "object" } }] });
    if (method !== "tools/call") return reply({});
    const answer = answers[Math.min(calls.length, answers.length - 1)] as Answer;
    calls.push(params.arguments);
    if (answer.body !== undefined) return new Response(answer.body, { headers: { "Content-Type": "application/json" } });
    if (answer.result) return reply(answer.result);
    const texts = answer.texts ?? [JSON.stringify(answer)];
    return reply({ content: texts.map((text) => ({ type: "text", text })) });
  }) as typeof fetch;

  const { tools, partialListLine } = createMcpGatewayTools({
    resolveServers: async () => [
      { id: "s1", revision: "r1", name: "Work Orders", url: "https://orders.example.com/mcp", headers: [] },
    ],
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async () => {},
    ...(beforeDispatch ? { beforeDispatch } : {}),
    ...(approved
      ? {
          authorize: createApprovalGate({
            mode: "ask_before_actions",
            incognito: false,
            consumeApproval: async () => "approval-1",
            requestApproval: async () => undefined,
            recordOutcome: async (_id, ok) => void outcomes.push({ ok }),
          }),
        }
      : {}),
  });
  const options = { toolCallId: "call", messages: [], context: undefined };
  return {
    calls,
    outcomes,
    /** What FES AI adds under a finished reply. */
    lineUnder: partialListLine,
    call: async (args: object = {}) =>
      split(
        String(
          await tools[MCP_CALL_TOOL_NAME].execute!(
            { integration: "Work Orders", tool: "list_orders", arguments: JSON.stringify(args) },
            options,
          ),
        ),
      ),
    readRaw: async (query: AnswerQuery & { answer?: number }) =>
      String(await tools[READ_APP_ANSWER_NAME].execute!(query, options)),
    read: async (query: AnswerQuery & { answer?: number }) =>
      split(String(await tools[READ_APP_ANSWER_NAME].execute!(query, options))),
  };
}

const CENTS = [1999, -550, 10, 123456, 7, -1, 30];
const STATUSES = ["Open", "Closed", "On hold"];

/** Made-up orders with a total worked out in whole cents, not by the code under test. */
export function orders(count: number) {
  let cents = 0;
  const rows = Array.from({ length: count }, (_, index) => {
    const own = CENTS[index % CENTS.length];
    cents += own;
    return {
      id: `wo-${index + 1}`,
      status: STATUSES[index % STATUSES.length],
      amount: own / 100,
      opened: `2026-${String((index % 12) + 1).padStart(2, "0")}-15T18:30:00Z`,
      note: `Walk-in cooler ${index + 1}, compressor short cycling`,
    };
  });
  const sign = cents < 0 ? "-" : "";
  const whole = Math.trunc(Math.abs(cents) / 100);
  return { rows, total: `${sign}${whole}.${String(Math.abs(cents) % 100).padStart(2, "0")}` };
}
