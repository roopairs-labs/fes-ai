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
  toolName?: string;
  toolSchema?: object;
  response?: (params: { arguments: Record<string, unknown> }) => unknown;
  protocol?: string;
} = {}) {
  const name = options.toolName ?? tool;
  vi.useFakeTimers();
  vi.stubEnv("FES_CONNECTED_APPS", options.config === null ? "" :
    JSON.stringify([{ mcpUrl, partialApprovals: { [name]: options.config ?? standard } }]));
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
          name,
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
  const prepareDispatch = async () => {
    const approvalId = await id();
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    if (!row?.continuationStreamId) throw new Error("Expected the approval to start a continuation.");
    const { turn, call } = await toolsFor(row.continuationStreamId);
    return async () => {
      const result = await runApprovedCall(turn.approvedCall!, call);
      return { result, messages: withApprovedResult(turn.messages as ModelMessage[], turn.approvedCall!, result) };
    };
  };
  const dispatch = async () => (await prepareDispatch())();
  const ask = async ({ list = false } = {}) => {
    const { call, list: listTools } = await toolsFor(first.streamId);
    const toolOptions = { toolCallId: "job-1042", messages: [], context: undefined };
    if (list) await listTools({ integration }, toolOptions);
    const result = await call({ integration, tool: name, arguments: JSON.stringify(options.input ?? proposed) }, toolOptions);
    await t.mutation(internal.inference.setAssistantStatus, { assistantId: first.assistantId, status: "complete" });
    return result;
  };
  return { t, sent, decide, dispatch, prepareDispatch, ask, card, id, replaceSchema: (next: object) => { schemaOnWire = next; } };
}

const oneJob = {
  action: "update", params: { id: "fixture_job_1042" },
  body: { title: "Cooling inspection", note: "Ask Lee", crew_message: "Bring spare filters" },
};
const oneItem = {
  action: "update", params: { id: 26 },
  body: { description: "Air filter", unit_price: "38.500", unit_cost: "7.000" },
};
const scopedSetting = (fields: string[] | "scalars") => ({
  singleRecord: {
    changes: "body", metaKey, fixed: { action: "update" },
    recordId: ["params", "id"], fields,
  },
});
const changeToolSchema = {
  type: "object",
  required: ["action", "body"],
  properties: {
    action: { type: "string" },
    params: { type: "object" },
    body: { type: "object", minProperties: 1 },
  },
};

test.each([
  ["jobs_change", oneJob, ["title", "note", "crew_message"], { note: "Ask Lee" }],
  ["catalog_change", oneItem, ["description", "unit_price", "unit_cost"], { description: "Air filter", unit_price: "38.500" }],
] as const)("a single %s update sends only selected scalars and the exact record ID", async (toolName, input, fields, body) => {
  const session = await setup({
    toolName, input, toolSchema: changeToolSchema, config: scopedSetting([...fields]),
    response: ({ arguments: args }) => ({
      content: [{ type: "text", text: "The fixture accepted the change." }],
      structuredContent: { appliedChanges: args.body },
    }),
  });
  await session.ask();
  expect(await session.card()).toMatchObject({
    partialApproval: { changes: "body", fields: [...fields].sort() },
  });
  expect(session.sent).toEqual([]);
  const selected = Object.keys(body).sort();
  expect(await session.decide(selected)).toEqual({ status: "approved" });
  await session.dispatch();
  expect(session.sent).toEqual([{
    name: toolName, arguments: { ...input, body },
    _meta: { [metaKey]: selected },
  }]);
  expect(await session.card()).toMatchObject({ partialApproval: { approved: selected, confirmed: selected } });
});

test.each([
  ["create", { ...oneJob, action: "create", params: {} }],
  ["schedule", { action: "schedule", params: { job_id: oneJob.params.id }, body: {
    begins_at: "2027-01-06T09:00:00-08:00", hours: "01:30", crew: [11, 12],
  } }],
  ["complete", { action: "complete", params: { job_id: oneJob.params.id },
    body: { no_signoff: true, reason: "Nobody on site" } }],
  ["save_summary", { action: "save_summary", params: { job_id: oneJob.params.id },
    body: { materials: [{ id: 11, price: "140.00" }], dispatch_message: "Bring a ladder" } }],
  ["missing action", { params: oneJob.params, body: oneJob.body }],
  ["a list change", { ...oneJob, body: { ...oneJob.body, note: [{ id: "fixture_line", quantity: 1 }] } }],
  ["a scalar array", { ...oneJob, body: { ...oneJob.body, note: ["first", "second"] } }],
  ["a nested object", { ...oneJob, body: { ...oneJob.body, note: { summary: "fixture" } } }],
  ["bulk action", { ...oneJob, params: { ids: ["fixture_one", "fixture_two"] } }],
  ["an array in the ID field", { ...oneJob, params: { id: ["fixture_one"] } }],
  ["a comma-separated ID", { ...oneJob, params: { id: "fixture_one,fixture_two" } }],
  ["a wildcard ID", { ...oneJob, params: { id: "*" } }],
  ["bulk field beside a single ID", { ...oneJob, params: { ...oneJob.params, all: true } }],
  ["a second mutable argument", { ...oneJob, query: { select: "all" } }],
  ["a scalar outside the field list", { ...oneJob, body: { ...oneJob.body, unlisted: 4 } }],
])("%s keeps exact whole-call approval with no requested-fields metadata", async (_name, input) => {
  const session = await setup({
    toolName: "jobs_change", input, toolSchema: changeToolSchema, config: scopedSetting(["title", "note", "crew_message"]),
  });
  await session.ask();
  expect(await session.card()).toMatchObject({ arguments: canonicalArguments(JSON.stringify(input)) });
  expect((await session.card())?.partialApproval).toBeUndefined();
  expect(session.sent).toEqual([]);
  await expect(session.decide(["title"])).rejects.toThrow("does not accept a selection of fields");
  expect(await session.decide()).toEqual({ status: "approved" });
  await session.dispatch();
  expect(session.sent).toEqual([{ name: "jobs_change", arguments: input }]);
});

test.each([
  { ...scopedSetting("scalars"), changes: "body" },
  { singleRecord: { ...scopedSetting("scalars").singleRecord, fields: [] } },
  { singleRecord: { ...scopedSetting("scalars").singleRecord, recordId: ["action"] } },
  { singleRecord: { ...scopedSetting("scalars").singleRecord, listMode: "positional-patch" } },
  { singleRecord: { ...scopedSetting("scalars").singleRecord, fixed: {} } },
  { singleRecord: { ...scopedSetting("scalars").singleRecord, fixed: { action: ["update"] } } },
  { changes: "body", scope: { fixed: { action: "update" } } },
  { changes: "body", metaKey: "invalid" },
])("an unreadable rule never becomes a looser field approval", async (config) => {
  const session = await setup({ input: oneJob, toolSchema: changeToolSchema, config });
  await session.ask();
  expect(await session.card()).toMatchObject({ arguments: canonicalArguments(JSON.stringify(oneJob)) });
  expect((await session.card())?.partialApproval).toBeUndefined();
  expect(session.sent).toEqual([]);
});

test("scalar mode compares fixed arguments by value and preserves falsy changes", async () => {
  const input = {
    action: "update", merge: false, params: { id: "fixture_1" },
    body: { active: false, quantity: 0, assignee: null },
  };
  const session = await setup({
    input, toolSchema: changeToolSchema,
    config: { singleRecord: { ...scopedSetting("scalars").singleRecord, fixed: { action: "update", merge: false } } },
  });
  await session.ask();
  expect((await session.card())?.partialApproval?.fields).toEqual(["active", "assignee", "quantity"]);
  expect(await session.decide(["active", "assignee", "quantity"])).toEqual({ status: "approved" });
  await session.dispatch();
  expect(session.sent).toEqual([{ name: tool, arguments: input, _meta: { [metaKey]: ["active", "assignee", "quantity"] } }]);
});

test("changing a rule after selection cancels it rather than dispatching the full call", async () => {
  const session = await setup({
    input: oneJob, toolSchema: changeToolSchema, config: scopedSetting("scalars"),
  });
  await session.ask();
  expect((await session.card())?.partialApproval?.fields).toEqual(["crew_message", "note", "title"]);
  expect(await session.decide(["title"])).toEqual({ status: "approved" });
  const dispatch = await session.prepareDispatch();
  vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify([{ mcpUrl, partialApprovals: { [tool]: scopedSetting(["note"]) } }]));
  await dispatch();
  expect(await session.card()).toMatchObject({ outcome: "cancelled", reason: expect.stringContaining("settings changed") });
  expect(session.sent).toEqual([]);
});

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
