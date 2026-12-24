/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Live chart and React artifact bindings read an integration from a plain
   action, hours after the chat that wrote them. Those reads go through the
   same gated MCP transport as a chat tool call (access re-read before each
   request) and the same read-only policy: a binding may only run a tool the
   server itself marks read-only. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const MCP_URL = "https://mcp.example.com/mcp";

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function seed(t: T, tool: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: MCP_URL,
      enabled: true,
      authMode: "headers",
      headers: [],
      createdAt: now,
      updatedAt: now,
    });
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Issues",
      createdAt: now,
      updatedAt: now,
    });
    const messageId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      phases: [
        {
          kind: "chart",
          chart: {
            type: "bar",
            title: "Open issues",
            categories: ["a"],
            series: [{ name: "count", values: [1] }],
            binding: { integration: "Tracker", tool, categoryField: "team", aggregate: "count" },
          },
        },
      ],
    });
    const htmlId = await ctx.db.insert("htmlArtifacts", {
      userId: "bob",
      threadId,
      kind: "inline",
      runtime: "react",
      title: "Issues",
      status: "complete",
      bindings: [{ id: "issues", integration: "Tracker", tool }],
      updatedAt: now,
    });
    return { seat, messageId, htmlId };
  });
}

/** A fake MCP server. `onRequest` runs before each answer. */
function fakeMcp(
  tools: { name: string; annotations?: Record<string, unknown> }[],
  onRequest: (method: string) => Promise<void> = async () => {},
) {
  const methods: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith(MCP_URL)) return new Response("not expected", { status: 400 });
    const body = JSON.parse(String(init?.body ?? "{}")) as { method: string; id?: number };
    methods.push(body.method);
    await onRequest(body.method);
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({});
    if (body.method === "tools/list") return reply({ tools });
    if (body.method === "tools/call") {
      return reply({ content: [{ type: "text", text: JSON.stringify([{ team: "east" }, { team: "west" }]) }] });
    }
    return new Response(null, { status: 202 });
  });
  vi.stubGlobal("fetch", fetch);
  return methods;
}

const READ_ONLY = { readOnlyHint: true };

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("binding reads", () => {
  test("a read-only tool runs through a chart binding", async () => {
    const t = setup();
    const { messageId } = await seed(t, "list_issues");
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }]);
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(true);
    expect(methods).toContain("tools/call");
  });

  test("a member removed mid-read gets no binding request (chart)", async () => {
    const t = setup();
    const { seat, messageId } = await seed(t, "list_issues");
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }], async (method) => {
      if (method === "initialize") {
        await t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
      }
    });
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(false);
    expect(methods).not.toContain("tools/call");
    // Nothing went out after the first request that saw the seat.
    expect(methods).toEqual(["initialize"]);
    // An access failure is a state of the account: never cached.
    const cached = await t.run((ctx) => ctx.db.query("artifactBindingCache").collect());
    expect(cached).toEqual([]);
  });

  test("a member removed mid-read gets no binding request (React artifact)", async () => {
    const t = setup();
    const { seat, htmlId } = await seed(t, "list_issues");
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }], async (method) => {
      if (method === "initialize") {
        await t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
      }
    });
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runBinding, { htmlId, bindingId: "issues" });
    expect(result.ok).toBe(false);
    expect(methods).not.toContain("tools/call");
  });

  test("a removed member's binding sends nothing at all", async () => {
    const t = setup();
    const { seat, messageId } = await seed(t, "list_issues");
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }]);
    await expect(
      t.withIdentity(BOB).action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 }),
    ).rejects.toThrow();
    expect(methods).toEqual([]);
  });

  test("a non-read-only tool is refused through a chart binding", async () => {
    const t = setup();
    const { messageId } = await seed(t, "close_issue");
    const methods = fakeMcp([{ name: "close_issue" }]);
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/read-only/);
    expect(methods).not.toContain("tools/call");
  });

  test("a non-read-only tool is refused through a React artifact binding", async () => {
    const t = setup();
    const { htmlId } = await seed(t, "close_issue");
    const methods = fakeMcp([{ name: "close_issue", annotations: { readOnlyHint: false } }]);
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runBinding, { htmlId, bindingId: "issues" });
    expect(result.ok).toBe(false);
    expect(methods).not.toContain("tools/call");
  });

  test("a tool the server doesn't list is refused", async () => {
    const t = setup();
    const { messageId } = await seed(t, "secret_tool");
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }]);
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(false);
    expect(methods).not.toContain("tools/call");
  });
});
