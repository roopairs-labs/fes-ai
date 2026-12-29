/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import type { ModelMessage } from "ai";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { runApprovedCall, withApprovedResult } from "../inference/approvedCall";
import { assistantHistoryEvents } from "../inference/attachments";
import { createChatApprovalGate } from "../inference/chatApprovalGate";
import { createMcpGatewayTools, MCP_CALL_TOOL_NAME, MCP_LIST_TOOLS_NAME } from "../inference/mcp";
import { mcpCallParams } from "../inference/mcpCallParams";
import { isMcpAppMetaKey } from "../connectedApps/metaKey";
import schema from "../schema";
import { appendUserTurn } from "../turns";
import { canonicalArguments } from "./policy";

const modules = import.meta.glob("/convex/**/*.ts");
const user = { subject: "fixture-member", issuer: "https://app.example.test", tokenIdentifier: "https://app.example.test|fixture-member" };
const integration = "Acme Jobs";
const mcpUrl = "https://mcp.acme-jobs.example/mcp";
const tool = "update_job";
const metaKey = "example.com/approved-fields";
const standard = { changes: "changes", metaKey };
const proposed = { jobId: 1042, changes: { status: "Ready", note: "Keep this out of the write." } };
const projected = { jobId: 1042, changes: { status: "Ready" } };
const inputSchema = {
  type: "object",
  required: ["jobId", "changes"],
  additionalProperties: false,
  properties: {
    jobId: { type: "integer" },
    changes: { type: "object", minProperties: 1, additionalProperties: false, properties: {
      note: { type: "string" }, status: { type: "string" },
    } },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function setup(options: {
  config?: object | null;
  input?: Record<string, unknown>;
  toolSchema?: object;
  response?: (params: { arguments: Record<string, unknown> }) => unknown;
  protocol?: string;
} = {}) {
  vi.useFakeTimers();
  vi.stubEnv("FES_CONNECTED_APPS", options.config === null ? "" :
    JSON.stringify([{ mcpUrl, partialApprovals: { [tool]: options.config ?? standard } }]));
  const t = convexTest(schema, modules);
  streaming.register(t);
  const person = t.withIdentity(user);
  const first = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", { userId: user.subject, title: "Job 1042", createdAt: now, updatedAt: now });
    await ctx.db.insert("mcpServers", { name: integration, url: mcpUrl, userId: user.subject, enabled: true, createdAt: now, updatedAt: now });
    return appendUserTurn(ctx, {
      threadId, userId: user.subject, content: "Update job 1042.", model: "Auto", now,
      options: { model: "Auto", thinking: false, search: false },
      attachments: undefined, mentions: undefined, skillMentions: undefined, userName: undefined,
    });
  });
  let schemaOnWire = options.toolSchema ?? inputSchema;
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe(mcpUrl);
    const { id, method, params } = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "initialize": return reply({ protocolVersion: options.protocol ?? "2025-06-18" });
      case "notifications/initialized": return new Response(null, { status: 202 });
      case "tools/list": return reply({
        tools: [{
          name: tool,
          inputSchema: schemaOnWire,
          description: "Update a job",
          _meta: { "example.com/partialApproval": { changes: "spoofed", metaKey: "spoofed/key" } },
        }],
      });
      case "tools/call": {
        sent.push(params);
        return reply(options.response ? options.response(params) : {
          content: [{ type: "text", text: "Job 1042 updated." }],
          structuredContent: { appliedChanges: params.arguments.changes },
        });
      }
      default: throw new Error(`Unexpected fixture method: ${method}`);
    }
  });
  const toolsFor = async (streamId: string) => {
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
    return { turn, call: gateway.tools[MCP_CALL_TOOL_NAME].execute!, list: gateway.tools[MCP_LIST_TOOLS_NAME].execute! };
  };
  const card = async () => {
    const message = await t.run((ctx) => ctx.db.get(first.assistantId));
    return message?.phases?.find((phase) => phase.kind === "approval");
  };
  const id = async () => {
    const approvalId = (await card())?.approvalId;
    if (!approvalId) throw new Error("Expected a fixture approval card.");
    return approvalId as Id<"agentApprovals">;
  };
  const decide = async (approvedFields?: string[], decision: "approved" | "denied" = "approved") => {
    const approvalId = await id();
    return approvedFields && decision === "approved"
      ? person.mutation(api.agentFieldApprovals.approveFields, { approvalId, decision, approvedFields })
      : person.mutation(api.agentApprovals.decideApproval, { approvalId, decision });
  };
  const dispatch = async () => {
    const approvalId = await id();
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    if (!row?.continuationStreamId) throw new Error("Expected the approval to start a continuation.");
    const { turn, call } = await toolsFor(row.continuationStreamId);
    const result = await runApprovedCall(turn.approvedCall!, call);
    return { result, messages: withApprovedResult(turn.messages as ModelMessage[], turn.approvedCall!, result) };
  };
  const ask = async ({ list = false } = {}) => {
    const { call, list: listTools } = await toolsFor(first.streamId);
    const toolOptions = { toolCallId: "job-1042", messages: [], context: undefined };
    if (list) await listTools({ integration }, toolOptions);
    const result = await call({ integration, tool, arguments: JSON.stringify(options.input ?? proposed) }, toolOptions);
    await t.mutation(internal.inference.setAssistantStatus, { assistantId: first.assistantId, status: "complete" });
    return result;
  };
  return { t, sent, decide, dispatch, ask, card, id, replaceSchema: (next: object) => { schemaOnWire = next; } };
}

test("only the winner of two tabs can send its exact selection, and the saved outcome is immutable", async () => {
  const session = await setup({
    toolSchema: { ...inputSchema, description: "Full  description that tools/list compacts. ".repeat(18) },
  });
  expect(await session.ask({ list: true })).toContain("Not run yet");
  expect((await session.card())?.partialApproval).toEqual({ changes: "changes", fields: ["note", "status"] });
  expect(session.sent).toEqual([]);
  await expect(session.decide()).rejects.toThrow("Choose the changes on this card");
  await expect(session.decide(["invented"])).rejects.toThrow("Choose only changes shown");
  await expect(session.decide(["status", "status"])).rejects.toThrow("Choose only changes shown");
  await expect(session.decide(["jobId"])).rejects.toThrow("Choose only changes shown");
  const selections = [["status"], ["note"]];
  const tabs = await Promise.allSettled(selections.map((fields) => session.decide(fields)));
  expect(tabs.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  const winner = selections[tabs.findIndex(({ status }) => status === "fulfilled")]![0]!;
  const loser = winner === "status" ? "note" : "status";
  const dispatch = await session.dispatch();
  expect(session.sent).toEqual([{
    name: tool,
    arguments: { jobId: 1042, changes: { [winner]: proposed.changes[winner as "status" | "note"] } },
    _meta: { [metaKey]: [winner] },
  }]);
  expect(dispatch.result).toContain(`Not approved, left as is: ${loser}.`);
  expect(JSON.stringify(dispatch.messages)).toContain("saved approval outcome below is authoritative");
  const saved = await session.card();
  expect(saved).toMatchObject({
    decision: "approved",
    outcome: "executed",
    partialApproval: { approved: [winner], confirmed: [winner] },
  });
  expect(assistantHistoryEvents({ phases: [saved!] }).join(" ")).toContain(dispatch.result.split("\n")[0]);
  const approvalId = await session.id();
  await session.t.mutation(internal.agentApprovals.recordApprovalOutcome, {
    approvalId, ok: false, delivery: "unknown", reason: "Late second result", confirmedFields: [loser],
  });
  expect(await session.card()).toEqual(saved);
  await expect(session.decide([loser])).rejects.toThrow("already answered");
});

test("a different proposal cannot silently replay the same projected write", async () => {
  const session = await setup();
  await session.ask();
  const approvalId = await session.id();
  await session.t.run(async (ctx) => {
    const pending = (await ctx.db.get(approvalId))!;
    const { _id, _creationTime, ...row } = pending;
    await ctx.db.insert("agentApprovals", {
      ...row,
      status: "used",
      outcome: "executed",
      arguments: canonicalArguments(JSON.stringify({
        ...proposed, changes: { ...proposed.changes, note: "Different proposal" },
      }))!,
      partialApproval: {
        ...row.partialApproval!,
        selection: { fields: ["status"], arguments: canonicalArguments(JSON.stringify(projected))! },
      },
    });
  });
  expect(await session.decide(["status"])).toEqual({ status: "cancelled" });
  expect(await session.card()).toMatchObject({ outcome: "cancelled", reason: expect.stringContaining("exact selection") });
  expect(session.sent).toEqual([]);
});

test("a single field can use selection without a metadata key", async () => {
  const session = await setup({ config: { changes: "changes" }, input: projected });
  await session.ask();
  expect((await session.card())?.partialApproval?.fields).toEqual(["status"]);
  expect(await session.decide(["status"])).toEqual({ status: "approved" });
  await session.dispatch();
  expect(session.sent).toEqual([{ name: tool, arguments: projected }]);
});

test("denying a field approval still sends nothing", async () => {
  const session = await setup();
  await session.ask();
  expect(await session.decide(undefined, "denied")).toEqual({ status: "denied" });
  expect(await session.card()).toMatchObject({ decision: "denied" });
  expect(session.sent).toEqual([]);
});

test("the configured positional patch keeps every row and sends list.field once", async () => {
  const input = {
    selectors: [1042, 1057],
    changes: { rows: [
      { note: "leave first note", status: "Ready" },
      { note: "leave second note", status: "Waiting" },
    ] },
  };
  const exact = { selectors: input.selectors, changes: { rows: [{ status: "Ready" }, { status: "Waiting" }] } };
  const session = await setup({
    config: { ...standard, listMode: "positional-patch" },
    input,
    toolSchema: {
      type: "object", required: ["selectors", "changes"],
      properties: { selectors: { type: "array", minItems: 2 }, changes: { type: "object", properties: {
        rows: { type: "array", minItems: 2, items: { type: "object", minProperties: 1 } },
      } } },
    },
  });
  await session.ask();
  expect((await session.card())?.partialApproval?.fields).toEqual(["rows.note", "rows.status"]);
  await session.decide(["rows.status"]);
  expect((await session.dispatch()).result).toContain("Confirmed changed fields:");
  expect(session.sent).toEqual([{ name: tool, arguments: exact, _meta: { [metaKey]: ["rows.status"] } }]);
});

test("a list without positional patch opt-in never gets an actionable card", async () => {
  const session = await setup({ input: { changes: { rows: [{ status: "Ready" }] } } });
  expect(await session.ask()).toContain("lists can be changed field by field");
  expect(await session.card()).toBeUndefined();
  expect(session.sent).toEqual([]);
});

test("a selection that empties a row cancels the card without moving a target", async () => {
  const session = await setup({
    config: { ...standard, listMode: "positional-patch" },
    input: { jobIds: [1042, 1043], changes: { rows: [{ status: "Ready" }, { note: "Add note" }] } },
    toolSchema: { type: "object" },
  });
  await session.ask();
  expect(await session.decide(["rows.status"])).toEqual({ status: "cancelled" });
  expect(await session.card()).toMatchObject({ outcome: "cancelled", reason: expect.stringContaining("row with no fields") });
  expect(session.sent).toEqual([]);
});

test.each([
  { ...inputSchema, dependentRequired: { jobId: ["extra"] } },
  { ...inputSchema, properties: { ...inputSchema.properties, changes: { ...inputSchema.properties.changes, required: ["note"] } } },
  { ...inputSchema, properties: { ...inputSchema.properties, jobId: { maximum: 100 } } },
  { ...inputSchema, $ref: "https://example.com/unavailable-schema" },
])("an invalid or unverified projected schema records a no-send result", async (toolSchema) => {
  const session = await setup({ toolSchema });
  await session.ask();
  expect(await session.decide(["status"])).toEqual({ status: "cancelled" });
  expect(await session.card()).toMatchObject({ outcome: "cancelled", reason: expect.stringContaining("input rules") });
  expect(session.sent).toEqual([]);
});

test("the live schema changing after approval closes the card without sending", async () => {
  const session = await setup();
  await session.ask();
  await session.decide(["status"]);
  session.replaceSchema({ ...inputSchema, title: "Changed listing" });
  expect((await session.dispatch()).result).toContain("changed which fields it accepts");
  expect(await session.card()).toMatchObject({ outcome: "cancelled" });
  expect(session.sent).toEqual([]);
});

test.each([
  { config: null },
  { config: standard, input: { jobId: 1042 } },
  { config: standard, input: { jobId: 1042, changes: {} } },
])("missing opt-in or no change fields uses the unchanged approval and wire shape", async (options) => {
  const session = await setup(options);
  expect(await session.ask()).toContain("Not run yet");
  expect((await session.card())?.partialApproval).toBeUndefined();
  expect(await session.decide()).toEqual({ status: "approved" });
  expect((await session.dispatch()).result).toContain("Job 1042 updated.");
  expect(session.sent).toEqual([{ name: tool, arguments: options.input ?? proposed }]);
});

test("unstructured success text is not proof of a change", async () => {
  const session = await setup({ response: () => ({ content: [{ type: "text", text: "Everything updated." }] }) });
  await session.ask();
  await session.decide(["status"]);
  const { result } = await session.dispatch();
  expect(result).toContain("Approved but not confirmed: status.");
  expect(result).not.toContain("Everything updated");
  expect(await session.card()).toMatchObject({ outcome: "unknown", partialApproval: { approved: ["status"], confirmed: [] } });
  expect(session.sent).toEqual([{ name: tool, arguments: projected, _meta: { [metaKey]: ["status"] } }]);
});

test("a receipt for an unapproved field cannot be shown as a confirmed result", async () => {
  const session = await setup({ response: () => ({
    structuredContent: { appliedChanges: { status: "Ready", note: "Not approved" } },
  }) });
  await session.ask();
  await session.decide(["status"]);
  const { result } = await session.dispatch();
  expect(result).toContain("Not approved or sent by FES AI: note.");
  expect(result).not.toContain("Confirmed changed fields");
  expect(await session.card()).toMatchObject({ outcome: "unknown", partialApproval: { approved: ["status"], confirmed: [] } });
});

test("a named app refusal in error text is not mistaken for a receipt", async () => {
  const session = await setup({ response: () => ({
    isError: true,
    content: [{ type: "text", text: JSON.stringify({
      ok: false, kind: "fields_not_requested", fields: ["status"], message: "Not part of the original request.",
    }) }],
  }) });
  await session.ask();
  await session.decide(["status"]);
  const { result } = await session.dispatch();
  expect(result).not.toContain("Confirmed changed fields");
  expect(result).toContain("didn’t match its request");
  expect(await session.card()).toMatchObject({ outcome: "failed", partialApproval: { approved: ["status"], confirmed: [] } });
});

test("an older negotiated MCP version cannot send partial approval metadata", async () => {
  const session = await setup({ protocol: "2025-03-26" });
  await session.ask();
  await session.decide(["status"]);
  expect((await session.dispatch()).result).toContain("did not agree to MCP 2025-06-18");
  expect(await session.card()).toMatchObject({ outcome: "cancelled" });
  expect(session.sent).toEqual([]);
});

test("MCP metadata is namespaced and independently composed without silent overwrite", () => {
  const opened = { "fixture.example/opened-record": { id: "record-1042" } };
  expect(mcpCallParams(tool, projected, opened, { [metaKey]: ["status"] })).toEqual({
    name: tool, arguments: projected, _meta: { ...opened, [metaKey]: ["status"] },
  });
  expect(mcpCallParams(tool, projected, opened, opened)).toBeNull();
  expect(mcpCallParams(tool, projected, undefined, {})).toEqual({ name: tool, arguments: projected });
  expect(["example.com/approved-fields", "fixture-team.example/Approved_Fields.v1"].every(isMcpAppMetaKey)).toBe(true);
  expect(["progressToken", "example.com/", "example.com/-fields", "tools.mcp.com/fields", "api.modelcontextprotocol.org/fields",
    "1example.com/fields", "example-.com/fields", "example.com/only/two"].some(isMcpAppMetaKey)).toBe(false);
});
