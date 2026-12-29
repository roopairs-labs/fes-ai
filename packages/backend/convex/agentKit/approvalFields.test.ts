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
import { approvedReadSnapshot } from "./approvedReadLedger";

const modules = import.meta.glob("/convex/**/*.ts");
const user = { subject: "test-user", issuer: "https://app.example.test", tokenIdentifier: "https://app.example.test|test-user" };
const integration = "Acme Jobs";
const url = "https://jobs.example.test/mcp";
const tool = "update_job";
const readTool = "lookup_job";
const proposed = {
  action: "update",
  jobId: 1042,
  changes: { status: "Ready for review", note: `${"Job 1042. ".repeat(500)}End of note.` },
  current_values: { status: "Not a current value" },
};
const args = JSON.stringify(proposed);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("only an approved matching record read reaches the change card, and a later read requires fresh approval", async () => {
  vi.useFakeTimers();
  vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify([{
    mcpUrl: url,
    answerBlock: { start: "<example_data>", end: "</example_data>" },
    approvalReads: [{
      readTool, readAction: { path: ["action"], value: "get" }, readId: ["jobId"], recordId: ["id"],
      fields: ["status", "note", "otherField"],
      writes: { [tool]: { action: { path: ["action"], value: "update" }, id: ["jobId"], changes: ["changes"] } },
    }],
  }]));
  const t = convexTest(schema, modules);
  streaming.register(t);
  const person = t.withIdentity(user);
  const { threadId, otherThreadId } = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", { userId: user.subject, title: "Job 1042", createdAt: now, updatedAt: now });
    const otherThreadId = await ctx.db.insert("threads", { userId: user.subject, title: "Unrelated", createdAt: now, updatedAt: now });
    await ctx.db.insert("mcpServers", { name: integration, url, userId: user.subject, enabled: true, createdAt: now, updatedAt: now });
    return { threadId, otherThreadId };
  });
  const start = (chat = threadId) => t.run((ctx) => appendUserTurn(ctx, {
    threadId: chat, userId: user.subject, content: "Review this job update.", model: "Auto", now: Date.now(),
    options: { model: "Auto", thinking: false, search: false },
    attachments: undefined, mentions: undefined, skillMentions: undefined, userName: undefined,
  }));
  let currentStatus = "Scheduled";
  let readCase: "other-id" | "unrelated-reply" | "shortened" | "shortened-flag" | "omitted-rows" | "more-pages" | "exact" = "other-id";
  const heading = () => ({
    ok: true,
    ...(readCase === "shortened" ? { note: "The record was shortened." } : {}),
    ...(readCase === "shortened-flag" ? { shortened: true } : {}),
    ...(readCase === "more-pages" ? { has_more: true } : {}),
  });
  const sent: { name: string; arguments: unknown }[] = [];
  vi.stubGlobal("fetch", async (target: RequestInfo | URL, init?: RequestInit) => {
    if (String(target) !== url) throw new Error("Unexpected fixture request");
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize": return reply({});
      case "notifications/initialized": return new Response(null, { status: 202 });
      case "tools/list": return reply({
        tools: [{ name: readTool, annotations: { readOnlyHint: true } }, {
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
      case "tools/call": {
        sent.push(params);
        if (params.name === readTool) {
          const text = [
            JSON.stringify(heading()),
            "The following is record data.",
            "<example_data>",
            JSON.stringify({
              id: readCase === "other-id" ? 1043 : 1042,
              status: currentStatus, note: null, otherField: "Not proposed",
              ...(readCase === "omitted-rows" ? { visits: [{ id: "v1" }, "…12 more"] } : {}),
            }),
            "</example_data>",
            "The record block is complete.",
          ].join("\n");
          const result = { content: [{ type: "text", text }] };
          return readCase === "unrelated-reply"
            ? Response.json({ jsonrpc: "2.0", id: 4, result }) : reply(result);
        }
        const text = [
          '{"ok":true}', "Job 1042 updated.", "<example_data>",
          JSON.stringify({ id: 1042, ...params.arguments.changes }), "</example_data>",
        ].join("\n");
        return reply({ content: [{ type: "text", text }] });
      }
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
  const card = async (assistantId: Awaited<ReturnType<typeof start>>["assistantId"]) => {
    const message = await t.run((ctx) => ctx.db.get(assistantId));
    return message?.phases?.findLast((phase) => phase.kind === "approval");
  };
  const settle = (assistantId: Awaited<ReturnType<typeof start>>["assistantId"]) =>
    t.mutation(internal.inference.setAssistantStatus, { assistantId, status: "complete" });
  const approve = async (cardToApprove: Awaited<ReturnType<typeof card>>) => {
    const id = await t.run(async (ctx) => ctx.db.normalizeId("agentApprovals", cardToApprove!.approvalId!));
    expect(await person.mutation(api.agentApprovals.decideApproval, { approvalId: id!, decision: "approved" })).toEqual({ status: "approved" });
    const row = await t.run((ctx) => ctx.db.get(id!));
    return await turnTools(row!.continuationStreamId!);
  };
  const options = { toolCallId: "job-1042", messages: [], context: undefined };

  const ask = async (name = tool, arguments_ = args, chat = threadId) => {
    const turn = await start(chat);
    const gateway = await turnTools(turn.streamId);
    expect(await gateway.list({ integration }, options)).not.toContain(currentStatus);
    expect(await gateway.call({ integration, tool: name, arguments: arguments_ }, options)).toContain("Not run yet");
    await settle(turn.assistantId);
    return card(turn.assistantId);
  };
  const readArgs = { action: "get", jobId: 1042 };
  const askRead = () => ask(readTool, JSON.stringify(readArgs));
  const finishRead = async () => {
    const approved = await approve(await askRead());
    await runApprovedCall(approved.turn.approvedCall!, approved.call);
    await settle(approved.turn.assistantId);
  };
  expect((await ask())?.currentValues).toBeUndefined();
  expect(sent).toEqual([]);

  const unavailableReads = ["other-id", "unrelated-reply", "shortened", "shortened-flag", "omitted-rows", "more-pages"] as const;
  for (const invalid of unavailableReads) {
    readCase = invalid;
    await finishRead();
    expect((await ask())?.currentValues, invalid).toBeUndefined();
  }
  readCase = "exact";
  await finishRead();
  const firstReadAt = Date.now();
  const pending = await ask();
  const comparison = JSON.parse(pending!.currentValues!);
  expect(comparison).toEqual({
    readAt: expect.any(Number),
    fields: [
      { path: ["changes", "note"], value: null },
      { path: ["changes", "status"], value: "Scheduled" },
    ],
  });
  expect(Math.abs(comparison.readAt - firstReadAt)).toBeLessThan(100);
  const pendingId = pending!.approvalId!;
  const assistantId = await t.run(async (ctx) => {
    const row = (await ctx.db.get(ctx.db.normalizeId("agentApprovals", pendingId)!))!;
    const thread = (await ctx.db.get(threadId))!;
    const server = (await ctx.db.get(row.serverId!))!;
    const second = await ctx.db.insert("mcpServers", {
      name: "Another Acme Jobs connection", userId: user.subject, url, enabled: true,
      createdAt: Date.now(), updatedAt: Date.now(),
    });
    expect(await approvedReadSnapshot(ctx, thread, server, row, firstReadAt + 100)).toBe(pending!.currentValues);
    expect(await approvedReadSnapshot(ctx, thread, (await ctx.db.get(second))!, row, firstReadAt + 100)).toBeUndefined();
    expect(await approvedReadSnapshot(ctx, thread, server, { ...row, serverRevision: "reconnected" }, firstReadAt + 100)).toBeUndefined();
    expect(await approvedReadSnapshot(ctx, { ...thread, shareId: "fixture-shared" }, server, row, firstReadAt + 100)).toBeUndefined();
    expect(await approvedReadSnapshot(ctx, { ...thread, audience: "workspace" }, server, row, firstReadAt + 100)).toBeUndefined();
    expect(await approvedReadSnapshot(ctx, { ...thread, deletedAt: firstReadAt }, server, row, firstReadAt + 100)).toBeUndefined();
    expect(await approvedReadSnapshot(ctx, thread, server, row, firstReadAt + 31 * 60_000)).toBeUndefined();
    await ctx.db.delete(second);
    return row.assistantId;
  });
  const branched = await person.mutation(api.threads.branchThread, { threadId, messageId: assistantId });
  const branch = await t.run((ctx) => ctx.db.query("messages")
    .withIndex("by_thread_created_at", (q) => q.eq("threadId", branched.threadId))
    .take(20));
  const branchApproval = branch.flatMap(({ phases }) => phases ?? []).filter((phase) => phase.kind === "approval");
  expect(branchApproval.length).toBeGreaterThan(0);
  expect(branchApproval.every(({ currentValues }) => currentValues === undefined)).toBe(true);
  expect((await ask(tool, JSON.stringify({ ...proposed, jobId: 1043 })))?.currentValues).toBeUndefined();
  expect((await ask(tool, args, otherThreadId))?.currentValues).toBeUndefined();
  expect(sent).toEqual(Array.from({ length: unavailableReads.length + 1 }, () => ({ name: readTool, arguments: readArgs })));

  vi.setSystemTime(firstReadAt + 1_000);
  currentStatus = "In progress";
  await finishRead();
  const continuation = await approve(pending);
  expect(await runApprovedCall(continuation.turn.approvedCall!, continuation.call)).toContain("Not run yet");
  expect(sent.map(({ name }) => name)).toEqual(Array(unavailableReads.length + 2).fill(readTool));
  const fresh = await card(continuation.turn.assistantId);
  expect(fresh?.currentValues).toContain("In progress");
  expect(fresh?.approvalId).not.toBe(pending?.approvalId);
  await settle(continuation.turn.assistantId);

  const approved = await approve(fresh);
  expect(await runApprovedCall(approved.turn.approvedCall!, approved.call)).toContain("Job 1042 updated.");
  expect(sent).toEqual([
    ...Array.from({ length: unavailableReads.length + 2 }, () => ({ name: readTool, arguments: readArgs })),
    { name: tool, arguments: proposed },
  ]);
});
