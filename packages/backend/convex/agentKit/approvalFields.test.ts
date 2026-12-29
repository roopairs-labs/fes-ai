/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { runApprovedCall } from "../inference/approvedCall";
import { createChatApprovalGate } from "../inference/chatApprovalGate";
import { createMcpGatewayTools, MCP_CALL_TOOL_NAME, MCP_LIST_TOOLS_NAME } from "../inference/mcp";
import schema from "../schema";
import { appendUserTurn } from "../turns";

const modules = import.meta.glob("/convex/**/*.ts");
const user = { subject: "test-user", issuer: "https://app.example.test", tokenIdentifier: "https://app.example.test|test-user" };
const integration = "Acme Jobs";
const url = "https://jobs.example.test/mcp";
const tool = "update_job";
const proposed = {
  jobId: 1042,
  changes: { status: "Ready for review", note: `${"Job 1042. ".repeat(500)}End of note.` },
  current_values: { status: "Not a current value" },
};
const args = JSON.stringify(proposed);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("only the connected app's exact-call current values reach its card and a changed snapshot needs approval", async () => {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  streaming.register(t);
  const person = t.withIdentity(user);
  const first = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", { userId: user.subject, title: "Job 1042", createdAt: now, updatedAt: now });
    await ctx.db.insert("mcpServers", { name: integration, url, userId: user.subject, enabled: true, createdAt: now, updatedAt: now });
    return {
      threadId,
      ...await appendUserTurn(ctx, {
        threadId, userId: user.subject, content: "Update job 1042.", model: "Auto", now,
        options: { model: "Auto", thinking: false, search: false },
        attachments: undefined, mentions: undefined, skillMentions: undefined, userName: undefined,
      }),
    };
  });
  let currentStatus = "Scheduled";
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (target: RequestInfo | URL, init?: RequestInit) => {
    if (String(target) !== url) throw new Error("Unexpected fixture request");
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize": return reply({});
      case "notifications/initialized": return new Response(null, { status: 202 });
      case "tools/list": return reply({
        tools: [{
          name: tool,
          inputSchema: { type: "object" },
          _meta: {
            "fes.ai/approval-current-values": {
              arguments: args,
              values: [
                { path: ["changes", "status"], value: currentStatus },
                { path: ["changes", "note"], value: null },
                { path: ["notRequested"], value: "Not part of this approval" },
              ],
            },
          },
        }],
      });
      case "tools/call":
        sent.push(params);
        return reply({ content: [{ type: "text", text: "Job 1042 updated." }] });
      default: throw new Error("Unexpected fixture method");
    }
  });
  const turnTools = async (streamId: string) => {
    const turn = await t.query(internal.inference.getRequestForStream, { streamId, userId: user.subject });
    const noop = async () => {};
    const gateway = createMcpGatewayTools({
      resolveServers: async () => turn.mcpServers.map((server) => ({
        id: server.id, revision: server.revision, name: server.name, url: server.url, headers: [],
      })),
      onToolResult: noop,
      onToolsListed: noop,
      onToolsListResult: noop,
      authorize: createChatApprovalGate({
        runMutation: t.mutation.bind(t) as Parameters<typeof createChatApprovalGate>[0]["runMutation"],
        userId: user.subject,
        turn,
        contentOffset: () => 0,
        onAccessDenied: noop,
        onApprovalRequested: noop,
      }),
    });
    return { turn, list: gateway.tools[MCP_LIST_TOOLS_NAME].execute!, call: gateway.tools[MCP_CALL_TOOL_NAME].execute! };
  };
  const card = async (assistantId: typeof first.assistantId) => {
    const message = await t.run((ctx) => ctx.db.get(assistantId));
    return message?.phases?.find((phase) => phase.kind === "approval");
  };
  const settle = (assistantId: typeof first.assistantId) =>
    t.mutation(internal.inference.setAssistantStatus, { assistantId, status: "complete" });
  const approve = async (cardToApprove: Awaited<ReturnType<typeof card>>) => {
    const id = await t.run(async (ctx) => ctx.db.normalizeId("agentApprovals", cardToApprove!.approvalId!));
    expect(await person.mutation(api.agentApprovals.decideApproval, { approvalId: id!, decision: "approved" })).toEqual({ status: "approved" });
    const row = await t.run((ctx) => ctx.db.get(id!));
    return await turnTools(row!.continuationStreamId!);
  };
  const options = { toolCallId: "job-1042", messages: [], context: undefined };

  const asking = await turnTools(first.streamId);
  expect(await asking.list({ integration }, options)).not.toContain(currentStatus);
  const otherRecord = JSON.stringify({ ...proposed, jobId: 1043 });
  expect(await asking.call({ integration, tool, arguments: otherRecord }, { ...options, toolCallId: "job-1043" })).toContain("Not run yet");
  expect((await card(first.assistantId))?.currentValues).toBeUndefined();
  expect(await asking.call({ integration, tool, arguments: args }, options)).toContain("Not run yet");
  const firstMessage = await t.run((ctx) => ctx.db.get(first.assistantId));
  const pending = firstMessage?.phases?.findLast((phase) => phase.kind === "approval");
  expect(pending?.kind === "approval" && JSON.parse(pending.currentValues!)).toEqual([
    { path: ["changes", "note"], value: null },
    { path: ["changes", "status"], value: "Scheduled" },
  ]);
  expect(sent).toEqual([]);
  await settle(first.assistantId);

  currentStatus = "In progress";
  const continuation = await approve(pending?.kind === "approval" ? pending : undefined);
  expect(await runApprovedCall(continuation.turn.approvedCall!, continuation.call)).toContain("Not run yet");
  expect(sent).toEqual([]);
  const fresh = await card(continuation.turn.assistantId);
  expect(fresh?.currentValues).toContain("In progress");
  expect(fresh?.approvalId).not.toBe(pending?.kind === "approval" && pending.approvalId);
  await settle(continuation.turn.assistantId);

  const approved = await approve(fresh);
  expect(await runApprovedCall(approved.turn.approvedCall!, approved.call)).toContain("Job 1042 updated.");
  expect(sent).toEqual([{ name: tool, arguments: proposed }]);
});
