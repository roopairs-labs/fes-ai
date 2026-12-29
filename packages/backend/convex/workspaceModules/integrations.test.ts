/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import { BINDING_READ_ALLOWLIST, PLAIN_CHAT_APPROVAL_KEY } from "../agentKit/policy";
import schema from "../schema";

/* What a member can and can't do while their admin has Integrations turned
   off. Nothing they connected is deleted: chats don't use it, and they can
   still see it, pause it and disconnect it. */

const modules = import.meta.glob("/convex/**/*.ts");

const OFF = "Your access to Integrations is turned off in this workspace. Ask a workspace admin to turn it on.";
const ORDERS_URL = "https://orders.example.com/mcp";
const TRACKER_URL = "https://backend.composio.dev/tool_router/trs_1/mcp";
const audited = BINDING_READ_ALLOWLIST as Record<string, readonly string[]>;

// Autumn answers the plan check. A refused call shouldn't get that far.
const plan = vi.hoisted(() => ({ checks: 0 }));
vi.mock("autumn-js", () => ({
  Autumn: class {
    async check() {
      plan.checks += 1;
      return { data: { allowed: true }, error: null };
    }
  },
}));

/** Every address a test tried to reach. */
let sent: string[] = [];

/** What a refused call says, or null when it went through. */
async function refusal(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
    return null;
  } catch (error) {
    return (error as { data?: unknown }).data ?? (error as Error).message;
  }
}

/** Acme with an owner, an admin and two members. Alice has connected an MCP
 *  server of her own, one she signed in to, and an app through Composio. */
async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const as = (subject: string) =>
    t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });
  const now = Date.now();
  const ids = await t.run(async (ctx) => {
    const acme = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "olivia", createdAt: now });
    const seat = (userId: string, role: "owner" | "admin" | "member") =>
      ctx.db.insert("memberships", {
        workspaceId: acme, userId, email: `${userId}@acme.test`, role, status: "active", createdAt: now, updatedAt: now,
      });
    await seat("olivia", "owner");
    await seat("adam", "admin");
    await seat("bob", "member");
    const aliceSeat = await seat("alice", "member");
    const server = { userId: "alice", enabled: true, headers: [], updatedAt: now };
    const orders = await ctx.db.insert("mcpServers", { ...server, name: "Work Orders", url: ORDERS_URL, createdAt: now });
    const calendar = await ctx.db.insert("mcpServers", {
      ...server, name: "Calendar", url: "https://calendar.example.com/mcp", authMode: "oauth", createdAt: now,
      oauth: {
        clientId: "client-1", authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: "https://auth.example.com/token", accessTokenCipher: "saved", connected: true,
      },
    });
    const tracker = await ctx.db.insert("mcpServers", {
      ...server, name: "Tracker", url: TRACKER_URL, createdAt: now,
      composio: { toolkit: "tracker", status: "connected", sessionId: "trs_1" },
    });
    const listing = await ctx.db.insert("integrations", {
      userId: "dev", name: "Parts lookup", mcpUrl: "https://parts.example.com/mcp", authMode: "none",
      enabled: true, status: "approved", createdAt: now, updatedAt: now,
    });
    const threadId = await ctx.db.insert("threads", { userId: "alice", title: "Cooler", createdAt: now, updatedAt: now });
    return { acme, aliceSeat, orders, calendar, tracker, listing, threadId };
  });
  const turn = (enabled: boolean) =>
    as("olivia").mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: ids.acme, expectedActorUserId: "olivia",
      targetMembershipId: ids.aliceSeat, targetUserId: "alice", module: "integrations", enabled,
    });
  const connected = () => t.run((ctx) => ctx.db.query("mcpServers").collect());
  /** What someone's next reply is told about their apps. */
  const reply = async (userId: string, threadId?: Id<"threads">) => {
    const { streamId } = await as(userId).mutation(api.messages.sendUserMessage, { threadId, content: "It's at 50F." });
    const { mcpServers, integrationsOff } = await t.query(internal.inference.getRequestForStream, { streamId, userId });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("messages").withIndex("by_stream_id", (q) => q.eq("streamId", streamId)).unique();
      await ctx.db.patch(row!._id, { status: "complete" });
    });
    return { apps: mcpServers.map(({ name }) => name), integrationsOff };
  };
  return { t, as, ...ids, turn, connected, reply };
}

for (const mode of ["public", "invite_only"] as const) {
  describe(`Integrations turned off for a member (${mode})`, () => {
    beforeEach(() => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
      vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
      vi.stubEnv("FES_WORKSPACE_BILLING", "on");
      vi.stubEnv("FES_GATE_CONNECTED_APPS", "on");
      vi.stubEnv("FES_GATE_CUSTOM_SERVERS", "on");
      vi.stubEnv("COMPOSIO_API_KEY", "test-only-not-a-key");
      plan.checks = 0;
      sent = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        sent.push(String(input));
        throw new Error("no network in tests");
      });
      // Keeps the reply each send schedules from running.
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    test("nothing new can be connected, changed or resumed, and each refusal says who can turn it on", async () => {
      const { as, orders, calendar, tracker, listing, turn, connected } = await setup();
      const alice = as("alice");
      const attempts: Record<string, () => Promise<unknown>> = {
        add: () => alice.mutation(api.mcpServers.addServer, { name: "Parts", url: "https://parts.example.com/mcp" }),
        change: () => alice.mutation(api.mcpServers.updateServer, { id: orders, name: "Renamed" }),
        resume: () => alice.mutation(api.mcpServers.setServerEnabled, { id: orders, enabled: true }),
        test: () => alice.action(api.mcpServers.testConnection, { id: orders, url: ORDERS_URL }),
        signIn: () => alice.action(api.mcpOAuthFlow.startOAuth, { id: calendar }),
        install: () => alice.action(api.integrationStore.install, { id: listing }),
        connect: () => alice.action(api.connectors.flow.connect, { toolkit: "gmail" }),
        reconnect: () => alice.action(api.connectors.flow.reconnect, { serverId: tracker }),
        reconnectListing: () => alice.action(api.integrationStore.startComposioConnect, { id: tracker }),
      };
      const answers = async () => {
        const said: Record<string, unknown> = {};
        for (const [name, attempt] of Object.entries(attempts)) said[name] = await refusal(attempt());
        return said;
      };
      const before = await connected();
      await turn(false);
      expect(await answers()).toEqual(Object.fromEntries(Object.keys(attempts).map((name) => [name, OFF])));
      expect({ rows: await connected(), sent, planChecks: plan.checks }).toEqual({ rows: before, sent: [], planChecks: 0 });

      // On again, each of them gets as far as it did before.
      await turn(true);
      expect(Object.values(await answers())).not.toContain(OFF);
      expect(plan.checks).toBeGreaterThan(0);
      expect(sent.length).toBeGreaterThan(0);
      expect((await connected()).map(({ name }) => name)).toContain("Parts lookup");
    });

    test("they still see what they connected, and can pause it or disconnect it", async () => {
      const { t, as, orders, calendar, tracker, listing, turn, connected } = await setup();
      const alice = as("alice");
      await alice.action(api.integrationStore.install, { id: listing });
      const reminder = await t.run((ctx) =>
        ctx.db.insert("composioCleanup", {
          kind: "account", providerId: "ca_0", userId: "alice", toolkit: "gmail", name: "Gmail",
          revoke: true, revokeState: "failed", attempts: 5, createdAt: Date.now(), failedAt: Date.now(),
        }),
      );
      const seen = async () => {
        const { connections, revocations } = await alice.query(api.connectors.overview.overview, {});
        return {
          servers: (await alice.query(api.mcpServers.listServers, {})).map(({ name, enabled }) => [name, enabled]),
          installed: (await alice.query(api.integrationStore.listInstalled, {})).map(({ name }) => name),
          connections: connections.map(({ name }) => name),
          reminders: revocations.map(({ name }) => name),
          suggested: (await alice.query(api.integrationStore.listSuggested, { ids: [listing] })).map(({ name }) => name),
        };
      };
      const before = await seen();
      expect(before).toEqual({
        servers: [["Work Orders", true], ["Calendar", true], ["Tracker", true], ["Parts lookup", true]],
        installed: ["Parts lookup"],
        connections: ["Tracker"],
        reminders: ["Gmail"],
        suggested: ["Parts lookup"],
      });
      await turn(false);
      expect(await seen()).toEqual(before);

      await alice.mutation(api.mcpServers.setServerEnabled, { id: orders, enabled: false });
      await alice.mutation(api.mcpOAuthFlow.disconnectOAuth, { id: calendar });
      await alice.mutation(api.connectors.overview.dismissRevocation, { cleanupId: reminder });
      await alice.action(api.connectors.flow.disconnect, { serverId: tracker });
      expect(await seen()).toMatchObject({
        servers: [["Work Orders", false], ["Calendar", true], ["Parts lookup", true]], connections: [], reminders: [],
      });
      expect((await connected()).find(({ name }) => name === "Calendar")?.oauth?.connected).toBe(false);
      for (const { _id } of await connected()) await alice.mutation(api.mcpServers.removeServer, { id: _id });
      expect(await connected()).toEqual([]);
    });

    test("a sign-in they had open isn't turned away", async () => {
      const { as, turn } = await setup();
      await turn(false);
      const alice = as("alice");
      expect(await refusal(alice.action(api.mcpOAuthFlow.finishOAuth, { state: "old", code: "code-1", iss: [] }))).toBe(
        "This sign-in link was already used or has expired. Check the connection in Integrations.",
      );
      expect(await refusal(alice.action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "old" }))).not.toBe(OFF);
      expect(await refusal(alice.action(api.connectors.finish.finishConnection, { serverId: "old", attemptId: "old" }))).toBe(
        "This connect link doesn't match a pending connection.",
      );
    });

    test("their chats carry on without their apps, and have them back when it's on again", async () => {
      const { reply, threadId, turn } = await setup();
      const before = await reply("alice", threadId);
      expect(before).toEqual({ apps: ["Work Orders", "Calendar", "Tracker"], integrationsOff: false });
      await turn(false);
      expect(await reply("alice", threadId)).toEqual({ apps: [], integrationsOff: true });
      expect(await reply("alice")).toEqual({ apps: [], integrationsOff: true });
      await turn(true);
      expect(await reply("alice", threadId)).toEqual(before);
    });

    test("nobody else is affected", async () => {
      const { t, as, acme, turn, reply } = await setup();
      await turn(false);
      await t.run(async (ctx) => {
        const row = { workspaceId: acme, orders: true, requests: true, updatedBy: "olivia", updatedAt: Date.now() };
        // Admins always have every module, whatever an old row says.
        await ctx.db.insert("workspaceModules", { ...row, userId: "adam", integrations: false });
        // Saved before Integrations had a switch.
        await ctx.db.insert("workspaceModules", { ...row, userId: "bob", orders: false });
      });
      // In invite only mode nobody gets this far without a seat.
      for (const userId of ["olivia", "adam", "bob", ...(mode === "public" ? ["nadia"] : [])]) {
        const add = as(userId).mutation(api.mcpServers.addServer, { name: "Work Orders", url: ORDERS_URL });
        expect([userId, await refusal(add)]).toEqual([userId, null]);
        expect([userId, await reply(userId)]).toEqual([userId, { apps: ["Work Orders"], integrationsOff: false }]);
      }
    });

    describe("an action a chat asked to take", () => {
      async function asked() {
        const s = await setup();
        const call = await s.t.run(async (ctx) => {
          const now = Date.now();
          const assistantId = await ctx.db.insert("messages", {
            threadId: s.threadId, userId: "alice", role: "assistant", content: "", createdAt: now, updatedAt: now,
            status: "complete", phases: [{ kind: "mcp", pending: true, contentOffset: 12 }],
          });
          return { assistantId, serverRevision: await mcpServerRevision((await ctx.db.get(s.orders))!) };
        });
        const action = {
          userId: "alice", threadId: s.threadId, agentKey: PLAIN_CHAT_APPROVAL_KEY, serverId: s.orders,
          serverRevision: call.serverRevision, tool: "create_work_order", arguments: '{"site":"Main St"}',
        };
        const ask = async (args = action.arguments) =>
          (await s.t.mutation(internal.agentApprovals.requestApproval, {
            ...action, arguments: args, integration: "Work Orders", assistantId: call.assistantId,
          })) as Id<"agentApprovals">;
        const approvalId = await ask();
        const answer = (decision: "approved" | "denied") =>
          s.as("alice").mutation(api.agentApprovals.decideApproval, { approvalId, decision });
        const use = () => s.t.mutation(internal.agentApprovals.consumeApproval, { ...action, approvalId });
        const stillBound = () => s.t.mutation(internal.agentApprovals.approvalStillBound, { approvalId, userId: "alice" });
        const cards = async () => (await s.t.run((ctx) => ctx.db.query("agentApprovals").collect())).length;
        const card = async () =>
          (await s.t.run((ctx) => ctx.db.get(call.assistantId)))?.phases?.find(
            (phase) => phase.kind === "approval" && phase.approvalId === approvalId,
          );
        return { ...s, ask, answer, use, stillBound, cards, card };
      }

      test("goes out while Integrations is on", async () => {
        const { answer, use, stillBound } = await asked();
        expect(await answer("approved")).toEqual({ status: "approved" });
        expect(await use()).not.toBeNull();
        expect(await stillBound()).toBeNull();
      });

      test("isn't put to them if it's turned off while the reply is still running", async () => {
        const { turn, ask, cards } = await asked();
        await ask('{"site":"Oak Ave"}');
        expect(await cards()).toBe(2);
        await turn(false);
        expect(await refusal(ask('{"site":"Elm St"}'))).toBe(OFF);
        expect(await cards()).toBe(2);
      });

      test("is cancelled if they approve it after it was turned off, and its card says who to ask", async () => {
        const { turn, answer, use, card } = await asked();
        await turn(false);
        expect(await answer("approved")).toEqual({ status: "cancelled" });
        expect(await card()).toMatchObject({ outcome: "cancelled", reason: OFF });
        expect(await use()).toBeNull();
      });

      test("can still be denied", async () => {
        const { turn, answer } = await asked();
        await turn(false);
        expect(await answer("denied")).toEqual({ status: "denied" });
      });

      test("doesn't go out if it's turned off after they approved it", async () => {
        const { turn, answer, use } = await asked();
        await answer("approved");
        await turn(false);
        expect(await use()).toBeNull();
      });

      test("is stopped if it's turned off just before the call leaves", async () => {
        const { turn, answer, use, stillBound } = await asked();
        await answer("approved");
        await use();
        await turn(false);
        expect(await stillBound()).toBe(OFF);
      });
    });

    describe("a live chart and a page that read from an app", () => {
      async function saved() {
        // The audited list is empty in the product. These tests audit one tool.
        audited.tracker = ["list_issues"];
        const s = await setup();
        const ids = await s.t.run(async (ctx) => {
          const now = Date.now();
          const binding = { integration: "Tracker", tool: "list_issues" };
          const messageId = await ctx.db.insert("messages", {
            threadId: s.threadId, userId: "alice", role: "assistant", content: "", createdAt: now, updatedAt: now,
            phases: [{
              kind: "chart",
              chart: {
                type: "bar", title: "Open issues", categories: ["east"], series: [{ name: "count", values: [1] }],
                binding: { ...binding, categoryField: "team", aggregate: "count" },
              },
            }],
          });
          const htmlId = await ctx.db.insert("htmlArtifacts", {
            userId: "alice", threadId: s.threadId, kind: "inline", runtime: "react", title: "Issues",
            status: "complete", bindings: [{ id: "issues", ...binding }], updatedAt: now,
          });
          return { messageId, htmlId };
        });
        const alice = s.as("alice");
        const chart = () => alice.action(api.artifactData.runChartBinding, { messageId: ids.messageId, phaseIndex: 0 });
        const page = () => alice.action(api.artifactData.runBinding, { htmlId: ids.htmlId, bindingId: "issues" });
        const cached = async () => (await s.t.run((ctx) => ctx.db.query("artifactBindingCache").collect())).length;
        return { ...s, chart, page, cached };
      }

      /** Tracker's own server. `during` runs while it answers. */
      function answering(during: () => Promise<unknown> = async () => {}) {
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          sent.push(String(input));
          const { id, method } = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method: string };
          const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
          if (method === "initialize") return answer({});
          if (method === "tools/list") return answer({ tools: [{ name: "list_issues", annotations: { readOnlyHint: true } }] });
          if (method !== "tools/call") return new Response(null, { status: 202 });
          await during();
          return answer({ content: [{ type: "text", text: '[{"team":"east"},{"team":"west"}]' }] });
        });
      }

      afterEach(() => {
        delete audited.tracker;
      });

      test("say it's turned off, send nothing and don't show what was read before", async () => {
        const { chart, page, turn } = await saved();
        answering();
        expect([(await chart()).ok, (await page()).ok]).toEqual([true, true]);
        await turn(false);
        sent = [];
        expect([await chart(), await page()]).toEqual([{ ok: false, error: OFF }, { ok: false, error: OFF }]);
        expect(sent).toEqual([]);
        await turn(true);
        expect([(await chart()).ok, (await page()).ok]).toEqual([true, true]);
      });

      test("keep nothing from a read that was under way", async () => {
        const { chart, turn, cached } = await saved();
        answering(() => turn(false));
        expect((await chart()).ok).toBe(false);
        expect(await cached()).toBe(0);
      });
    });
  });
}
