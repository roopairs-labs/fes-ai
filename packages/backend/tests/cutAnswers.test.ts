import { afterEach, describe, expect, test } from "bun:test";

import { createApprovalGate } from "../convex/agentKit/policy";
import { runApprovedCall, withApprovedResult } from "../convex/inference/approvedCall";
import { PARTLY_RAN_GUIDANCE } from "../convex/inference/callOutcome";
import { createMcpGatewayTools, MCP_CALL_TOOL_NAME, type McpCallOutcome } from "../convex/inference/mcp";

/* The model reads only the first 16,000 characters of an app's answer. When
   there was more, one line of ours under the block says so. The app here is a
   fake; nothing touches the network. */

const LIMIT = 16_000;
const CUT = "FES AI cut this answer at 16,000 characters, so it isn't all the app sent.";
const NOTE = `${CUT} If the call only looked something up, ask the app for less (fewer items, a narrower search or one page). Never repeat a call that sends or changes something.`;
const APPROVED_NOTE = `${CUT} Tell the user you only saw part of it, and don't make another call for the rest in this reply. If this one only looked something up, you may offer a narrower lookup (fewer items, a narrower search or one page).`;

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function connect(text: string, { tool = "list_orders", approved = false } = {}) {
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { id, method } = JSON.parse(String(init?.body));
    if (id === undefined) return new Response(null, { status: 202 });
    const result =
      method === "tools/list"
        ? { tools: [{ name: tool, inputSchema: { type: "object" } }] }
        : method === "tools/call"
          ? { content: [{ type: "text", text }] }
          : {};
    return Response.json({ jsonrpc: "2.0", id, result });
  }) as typeof fetch;
  const outcomes: boolean[] = [];
  const settled: McpCallOutcome[] = [];
  const gate = createApprovalGate({
    mode: "ask_before_actions",
    incognito: false,
    consumeApproval: async () => "approval-1",
    requestApproval: async () => undefined,
    recordOutcome: async (_id, ok) => void settled.push({ ok }),
  });
  const { tools } = createMcpGatewayTools({
    resolveServers: async () => [
      { id: "s1", revision: "r1", name: "Work Orders", url: "https://orders.example.com/mcp", headers: [] },
    ],
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async ({ ok }) => void outcomes.push(ok),
    ...(approved ? { authorize: gate } : {}),
  });
  const callTool = tools[MCP_CALL_TOOL_NAME].execute!;
  return {
    outcomes,
    settled,
    callTool,
    call: async () =>
      String(await callTool({ integration: "Work Orders", tool }, { toolCallId: "call", messages: [], context: undefined })),
  };
}

/** What the model reads, as the app's block and whatever follows it. */
function split(read: string) {
  const [block, ...ours] = read.split("\n</integration_data>");
  const text = block.split("\n").slice(2).join("\n");
  return { text, after: ours.join("\n</integration_data>") };
}

describe("a long answer from an app", () => {
  test("says under its block that it was cut", async () => {
    const app = connect(`${"a".repeat(LIMIT)}THE REST`);
    const { text, after } = split(await app.call());
    expect(text).toBe("a".repeat(LIMIT));
    expect(after).toBe(`\n${NOTE}`);
    expect(app.outcomes).toEqual([true]);
  });

  test("that just fits is all there, with no such line", async () => {
    const whole = "a".repeat(LIMIT);
    const { text, after } = split(await connect(whole).call());
    expect(text).toBe(whole);
    expect(after).toBe("");
  });

  for (const tool of ["list_orders", "create_order"]) {
    test(`to an approved ${tool} never asks the model to call again, and keeps what ran`, async () => {
      const app = connect("a".repeat(LIMIT + 1), { tool, approved: true });
      const call = { approvalId: "approval-1", integration: "Work Orders", tool, arguments: "{}" };
      const result = await runApprovedCall(call, app.callTool);
      expect(split(result).after).toBe(`\n${APPROVED_NOTE}`);
      expect(app.settled).toEqual([{ ok: true }]);
      expect(app.outcomes).toEqual([true]);
      const [message] = withApprovedResult([], call, result);
      expect(message.content).toContain(`</integration_data>\n${APPROVED_NOTE}\n</approved_action>`);
      expect(message.content).not.toContain("ask the app for less");
    });
  }

  test("to a batch that partly worked says it was cut, then what didn't work", async () => {
    const batch = JSON.stringify({
      successful: false,
      data: {
        results: [{ response: { successful: true, data: "a".repeat(LIMIT) } }, { response: { successful: false } }],
      },
    });
    const app = connect(batch, { tool: "COMPOSIO_MULTI_EXECUTE_TOOL", approved: true });
    const { after } = split(await app.call());
    expect(after.startsWith(`\n${APPROVED_NOTE}\n${PARTLY_RAN_GUIDANCE}`)).toBe(true);
    expect(app.settled).toEqual([{ ok: false }]);
  });
});
