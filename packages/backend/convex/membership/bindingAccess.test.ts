/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { BINDING_READ_ALLOWLIST } from "../agentKit/policy";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* Live chart and React artifact bindings read an integration from a plain
   action, hours after the chat that wrote them. Those reads go through the
   same gated MCP transport as a chat tool call (access re-read before each
   request, the OAuth refresh included) and the strictest tool policy there
   is: only a tool on the audited allowlist, keyed on a trusted provider
   preset and the exact tool name, may run. A server's own readOnlyHint is
   never trusted. Cached results are keyed on the connector revision and are
   never served or written once access has ended. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
// A Composio connector row (a trusted provider with a preset).
const MCP_URL = "https://backend.composio.dev/tool_router/trs_1/mcp";
const CUSTOM_URL = "https://mcp.example.com/mcp";
const TOKEN_URL = "https://auth.example.com/token";
const allowlist = BINDING_READ_ALLOWLIST as Record<string, readonly string[]>;

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

type ServerKind = "composio" | "custom" | "oauth";

async function seed(t: T, tool: string, kind: ServerKind = "composio") {
  const refreshCipher = kind === "oauth" ? await encryptSecret("refresh-1") : undefined;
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
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: kind === "composio" ? MCP_URL : CUSTOM_URL,
      enabled: true,
      authMode: kind === "oauth" ? "oauth" : "headers",
      headers: [],
      ...(kind === "composio"
        ? { composio: { toolkit: "tracker", status: "connected" as const, sessionId: "trs_1" } }
        : {}),
      ...(kind === "oauth"
        ? {
            oauth: {
              clientId: "client-1",
              authorizationEndpoint: "https://auth.example.com/authorize",
              tokenEndpoint: TOKEN_URL,
              refreshTokenCipher: refreshCipher,
              connected: true,
            },
          }
        : {}),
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
    return { seat, messageId, htmlId, serverId };
  });
}

/** A fake MCP server. `onRequest` runs before each answer. */
function fakeMcp(
  tools: { name: string; annotations?: Record<string, unknown> }[],
  onRequest: (method: string) => Promise<void> = async () => {},
) {
  const methods: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === TOKEN_URL) {
      methods.push("token");
      await onRequest("token");
      return Response.json({ access_token: "access-2", expires_in: 3600 });
    }
    if (!url.startsWith(MCP_URL) && !url.startsWith(CUSTOM_URL)) {
      return new Response("not expected", { status: 400 });
    }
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
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  // Fake, for the test keyring only.
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  // The audited list is empty in the product. Tests audit one tool.
  allowlist.tracker = ["list_issues"];
});
afterEach(() => {
  delete allowlist.tracker;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("binding reads", () => {
  test("an audited tool on a trusted preset runs through a chart binding", async () => {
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

  test("a tool off the audited list is refused before anything is sent", async () => {
    const t = setup();
    const { messageId } = await seed(t, "close_issue");
    const methods = fakeMcp([{ name: "close_issue", annotations: READ_ONLY }]);
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/audited read-only/);
    expect(methods).toEqual([]);
  });

  test("a custom server's self-reported readOnlyHint is never trusted", async () => {
    const t = setup();
    const { messageId } = await seed(t, "list_issues", "custom");
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }]);
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(false);
    expect(methods).toEqual([]);
  });

  test("with the shipped (empty) audited list, every binding is refused", async () => {
    const t = setup();
    delete allowlist.tracker;
    const { messageId } = await seed(t, "list_issues");
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }]);
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(false);
    expect(methods).toEqual([]);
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

  test("an OAuth server's binding is refused before its grant is refreshed", async () => {
    const t = setup();
    const { messageId, serverId } = await seed(t, "list_issues", "oauth");
    const methods = fakeMcp([{ name: "list_issues", annotations: READ_ONLY }]);
    const res = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(res.ok).toBe(false);
    // No preset, so never audited: no token POST and no MCP request.
    expect(methods).toEqual([]);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.lastError).toBeUndefined();
  });

  test("a read that finishes after removal is neither returned nor cached", async () => {
    const t = setup();
    const { seat, messageId } = await seed(t, "list_issues");
    fakeMcp([{ name: "list_issues" }], async (method) => {
      if (method === "tools/call") {
        await t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
      }
    });
    const result = await t
      .withIdentity(BOB)
      .action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(result.ok).toBe(false);
    expect(await t.run((ctx) => ctx.db.query("artifactBindingCache").collect())).toEqual([]);
  });

  test("a cached result is keyed on the connector revision", async () => {
    const t = setup();
    const { messageId, serverId } = await seed(t, "list_issues");
    const methods = fakeMcp([{ name: "list_issues" }]);
    const asBob = t.withIdentity(BOB);
    expect((await asBob.action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 })).ok).toBe(true);
    const callsAfterFirst = methods.filter((m) => m === "tools/call").length;
    // Served from cache while the connector is unchanged.
    const second = await asBob.action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(second.ok && second.cached).toBe(true);
    expect(methods.filter((m) => m === "tools/call").length).toBe(callsAfterFirst);
    // A reconnect to another account changes the revision: read live.
    await t.run((ctx) =>
      ctx.db.patch(serverId, {
        composio: { toolkit: "tracker", status: "connected", sessionId: "trs_1", connectedAccountId: "ca_2" },
      }),
    );
    const third = await asBob.action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(third.ok && third.cached).toBe(false);
  });

  test("a disconnected integration serves nothing stale", async () => {
    const t = setup();
    const { messageId, serverId } = await seed(t, "list_issues");
    fakeMcp([{ name: "list_issues" }]);
    const asBob = t.withIdentity(BOB);
    expect((await asBob.action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 })).ok).toBe(true);
    await t.run((ctx) => ctx.db.delete(serverId));
    const after = await asBob.action(api.artifactData.runChartBinding, { messageId, phaseIndex: 0 });
    expect(after.ok).toBe(false);
  });

});
