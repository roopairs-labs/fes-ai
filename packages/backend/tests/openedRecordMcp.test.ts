import { afterEach, describe, expect, test } from "bun:test";

import {
  openedRecordMetadata,
  OPENED_RECORD_REFUSAL_CODE,
  OPENED_RECORD_REFUSAL_REASON,
} from "../convex/connectedApps/openedRecord";
import type { ApprovedProjection } from "../convex/agentKit/partialApprovalOutcome";
import {
  createMcpGatewayTools,
  mcpCallTool,
  MCP_CALL_TOOL_NAME,
  type McpCallOutcome,
  type McpServerConfig,
} from "../convex/inference/mcp";
import { createTurnWords } from "../convex/inference/ownWords/turn";

const ENDPOINT = "https://jobs.example/mcp";
const KEY = "example.com/opened-record";
const FIELDS_KEY = "example.com/requested-fields";
const TOOL = "update_job";
const server: McpServerConfig = { id: "jobs-connector", name: "Acme Jobs", url: ENDPOINT, headers: [] };
const record = { serverId: server.id!, endpoint: ENDPOINT, kind: "job", id: "1042" };
const fetchBefore = globalThis.fetch;
const configBefore = process.env.FES_CONNECTED_APPS;

afterEach(() => {
  globalThis.fetch = fetchBefore;
  if (configBefore === undefined) delete process.env.FES_CONNECTED_APPS;
  else process.env.FES_CONNECTED_APPS = configBefore;
});

function configure(key: unknown = KEY) {
  process.env.FES_CONNECTED_APPS = JSON.stringify([{
    mcpUrl: ENDPOINT, openedRecord: { metaKey: key },
  }]);
}

function fakeMcp(toolResult: object, resultId?: number, initializeVersion?: string | null) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const { id, method, params } = body;
    calls.push({ method, params });
    const reply = (result: unknown, replyId = id) => Response.json({ jsonrpc: "2.0", id: replyId, result });
    if (method === "initialize") {
      return reply(initializeVersion === null ? {} : { protocolVersion: initializeVersion ?? params.protocolVersion });
    }
    if (method === "tools/list") return reply({ tools: [{ name: TOOL }] });
    if (method === "tools/call") return reply(toolResult, resultId);
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  return calls;
}

function gateway(
  openedRecord: typeof record | undefined,
  on: McpServerConfig = server,
  projection?: ApprovedProjection,
) {
  const settled: McpCallOutcome[] = [];
  const shown: { ok: boolean; error?: string; answeredError?: boolean; ended?: string }[] = [];
  let approved = 0;
  const words = createTurnWords();
  const { tools } = createMcpGatewayTools({
    resolveServers: async () => [on],
    openedRecord,
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onModelRead: words.hearCall,
    onToolResult: async ({ ok, error, answeredError, ended }) => {
      shown.push({ ok, error, answeredError, ended });
    },
    authorize: async () => {
      approved += 1;
      return { allow: true, projection, settle: async (outcome) => { settled.push(outcome); } };
    },
  });
  const execute = tools[MCP_CALL_TOOL_NAME]!.execute as (
    input: { integration: string; tool: string; arguments?: string },
    options: { toolCallId: string; messages: unknown[] },
  ) => Promise<string>;
  return {
    call: (id: string, attempt = "first") => execute(
      {
        integration: on.name,
        tool: TOOL,
        arguments: JSON.stringify(
          projection ? { id, changes: { status: "ready", note: "not approved" } } : { id, status: "ready" },
        ),
      },
      { toolCallId: attempt, messages: [] },
    ),
    settled,
    shown,
    words,
    approved: () => approved,
  };
}

describe("MCP opened record metadata", () => {
  test("is optional, is bound to the exact connector, and rejects reserved metadata keys", () => {
    delete process.env.FES_CONNECTED_APPS;
    expect(openedRecordMetadata(server, record)).toBeUndefined();
    configure();
    expect(openedRecordMetadata(server, undefined)).toBeUndefined();
    expect(openedRecordMetadata({ ...server, id: "other-connector" }, record)).toBeUndefined();
    expect(openedRecordMetadata({ ...server, url: `${ENDPOINT}/other` }, record)).toBeUndefined();
    expect(openedRecordMetadata(server, record)).toEqual({ [KEY]: { kind: "job", id: "1042" } });
    configure("team.mcp.example/opened-record");
    expect(openedRecordMetadata(server, record)).toBeNull();
  });

  test("separate gateway turns put only their own saved record into the outgoing tool calls", async () => {
    configure();
    const calls = fakeMcp({ content: [{ type: "text", text: "Job updated." }] });
    await Promise.all([
      gateway(record).call("1042"),
      gateway({ ...record, id: "2098" }).call("2098"),
    ]);
    const sent = calls.filter(({ method }) => method === "tools/call").map(({ params }) => params);
    expect(sent).toEqual(expect.arrayContaining([
      { name: TOOL, arguments: { id: "1042", status: "ready" }, _meta: { [KEY]: { kind: "job", id: "1042" } } },
      { name: TOOL, arguments: { id: "2098", status: "ready" }, _meta: { [KEY]: { kind: "job", id: "2098" } } },
    ]));
    expect(sent).toHaveLength(2);
    expect(calls.filter(({ method, params }) => method !== "tools/call" && params?._meta !== undefined)).toEqual([]);
  });

  test("tool calls omit opened record metadata without an exact configured source", async () => {
    configure();
    const calls = fakeMcp({ content: [{ type: "text", text: "Job found." }] });
    await gateway(undefined).call("1042");
    await gateway(record, { ...server, id: "a-different-app" }).call("1042");
    await gateway(record, { ...server, url: `${ENDPOINT}/other` }).call("1042");
    delete process.env.FES_CONNECTED_APPS;
    await gateway(record).call("1042");
    const sent = calls.filter(({ method }) => method === "tools/call").map(({ params }) => params);
    expect(sent).toEqual(Array.from({ length: 4 }, () => ({
      name: TOOL, arguments: { id: "1042", status: "ready" },
    })));
  });

  test.each(["2024-11-05", null])(
    "a record-bound action stops before dispatch when initialization reports %s",
    async (version) => {
      configure();
      const calls = fakeMcp({ content: [{ type: "text", text: "Job updated." }] }, undefined, version);
      const turn = gateway(record);
      const answer = await turn.call("1042");
      expect(calls.map(({ method }) => method)).toEqual([
        "initialize", "notifications/initialized", "tools/list", "initialize",
      ]);
      expect(turn.settled).toEqual([{ ok: false, delivery: "not_sent" }]);
      expect(answer).toContain("Nothing was sent.");
      expect(answer).toContain("the record you opened");
    },
  );

  test("an action without record or field metadata still works with an older app", async () => {
    configure();
    const calls = fakeMcp({ content: [{ type: "text", text: "Job updated." }] }, undefined, "2024-11-05");
    const turn = gateway(undefined);
    expect(await turn.call("1042")).toContain("Job updated.");
    expect(calls.filter(({ method }) => method === "tools/call")).toHaveLength(1);
    expect(turn.settled).toMatchObject([{ ok: true }]);
  });

  test("a conflict between the two trusted metadata keys prevents any request", async () => {
    configure();
    const calls = fakeMcp({ content: [{ type: "text", text: "Job updated." }] });
    await expect(mcpCallTool(ENDPOINT, [], TOOL, {}, {
      openedRecordMetadata: openedRecordMetadata(server, record) ?? undefined,
      partialApproval: { metadata: { [KEY]: ["status"] } },
    })).rejects.toThrow("conflicting metadata settings");
    expect(calls).toEqual([]);
  });

  test.each([
    ["record only", true, false, { [KEY]: { kind: "job", id: "1042" } }],
    ["fields only", false, true, { [FIELDS_KEY]: ["status"] }],
    ["both", true, true, { [KEY]: { kind: "job", id: "1042" }, [FIELDS_KEY]: ["status"] }],
    ["neither", false, false, undefined],
  ] as const)("sends the exact configured wire metadata: %s", async (_, withRecord, withFields, expected) => {
    process.env.FES_CONNECTED_APPS = JSON.stringify([{
      mcpUrl: ENDPOINT,
      ...(withRecord ? { openedRecord: { metaKey: KEY } } : {}),
      partialApprovals: { [TOOL]: { changes: "changes", ...(withFields ? { metaKey: FIELDS_KEY } : {}) } },
    }]);
    const calls = fakeMcp({ structuredContent: { applied: { status: "ready" } } });
    const projected = { id: "1042", changes: { status: "ready" } };
    await gateway(record, server, {
      changes: "changes",
      arguments: JSON.stringify(projected),
      fields: ["status", "note"],
      approved: ["status"],
      ...(withFields ? { metaKey: FIELDS_KEY } : {}),
    }).call("1042");
    expect(calls.filter(({ method }) => method === "tools/call")).toEqual([{
      method: "tools/call",
      params: { name: TOOL, arguments: projected, ...(expected ? { _meta: expected } : {}) },
    }]);
    expect(calls.filter(({ method, params }) => method !== "tools/call" && params?._meta !== undefined)).toEqual([]);
  });

  test("an opted-in app with unusable record metadata receives no call", async () => {
    const calls = fakeMcp({ content: [{ type: "text", text: "Job updated." }] });
    for (const key of [null, "", "team.mcp.example/opened-record"]) {
      configure(key);
      const turn = gateway(record);
      expect(await turn.call("1042")).toContain("record settings");
      expect(turn.approved()).toBe(0);
    }
    configure();
    expect(await gateway({ ...record, id: "" }).call("1042")).toContain("record settings");
    expect(calls).toEqual([]);
  });

  test("an app denial settles an approval as not run and suppresses a second call", async () => {
    configure();
    const calls = fakeMcp({
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ ok: false, kind: "different_record", message: "Request refused." }) }],
    });
    const turn = gateway(record);
    expect(await turn.call("2098")).toContain("Do not retry this change or make it another way");
    expect(await turn.call("2098", "second")).toContain(OPENED_RECORD_REFUSAL_REASON);
    expect(turn.settled).toEqual([{ ok: false, reason: OPENED_RECORD_REFUSAL_REASON }]);
    expect(turn.shown.map(({ error }) => error)).toEqual([OPENED_RECORD_REFUSAL_REASON, OPENED_RECORD_REFUSAL_REASON]);
    // The steps tell the card's story: nothing changed.
    expect(turn.shown.map(({ ended, answeredError }) => ({ ended, answeredError }))).toEqual(
      Array.from({ length: 2 }, () => ({ ended: "nothing_changed", answeredError: undefined })),
    );
    expect(turn.approved()).toBe(1);
    const sent = calls.filter(({ method }) => method === "tools/call");
    expect(sent).toEqual([{
      method: "tools/call",
      params: { name: TOOL, arguments: { id: "2098", status: "ready" }, _meta: { [KEY]: { kind: "job", id: "1042" } } },
    }]);
  });

  test("a repeated model diagnostic for a definite record refusal tells the person nothing changed", async () => {
    configure();
    fakeMcp({
      isError: true,
      content: [{ type: "text", text: '{"ok":false,"kind":"different_record"}' }],
    });
    const turn = gateway(record);
    const modelText = await turn.call("2098");
    let shown = "";
    for (const part of modelText) shown += turn.words.reply.push(part);
    shown += turn.words.reply.end();
    expect(shown.trim()).toBe("Acme Jobs couldn't do that. Nothing was changed.");
  });

  test("a similar error code or an unrelated reply cannot prove nothing changed", async () => {
    configure();
    for (const [result, resultId] of [
      [{ isError: true, code: OPENED_RECORD_REFUSAL_CODE, content: [{ type: "text", text: "Unknown result." }] }, undefined],
      [{ isError: true, content: [{ type: "text", text: '{"ok":false,"kind":"different_record"}' }] }, 4],
    ] as const) {
      fakeMcp(result, resultId);
      const turn = gateway(record);
      expect(await turn.call("2098")).not.toContain(OPENED_RECORD_REFUSAL_REASON);
      expect(turn.settled).toMatchObject([{ ok: false, delivery: "unknown" }]);
    }
  });
});
