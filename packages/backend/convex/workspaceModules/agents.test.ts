/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import schema from "../schema";

/* What a member can and can't do while their admin has Agents turned off.
   Unlike Orders and Service requests, the reads answer instead of refusing:
   a chat outlives its agent, so it carries on as the plain assistant. */

const modules = import.meta.glob("/convex/**/*.ts");

const OFF = "Your access to Agents is turned off in this workspace. Ask a workspace admin to turn it on.";
const STARTER = "starter:find-service";
const recipe = {
  name: "Walk-in Watch",
  instructions: "Help with walk-in cooler problems. Ask before acting.",
  tools: { builtin: [], integrations: ["Work Orders"] },
  skills: [],
  permissions: { mode: "ask_before_actions" as const },
  trigger: { kind: "chat" as const },
};

/** What a refused call says, or null when it went through. */
async function refusal(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
    return null;
  } catch (error) {
    return (error as { data?: unknown }).data ?? (error as Error).message;
  }
}

/** Acme with an owner, an admin and two members. Alice has an agent of her
 *  own and a chat that runs as it. */
async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const as = (subject: string) =>
    t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });
  const now = Date.now();
  const acme = await t.run((ctx) => ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "olivia", createdAt: now }));
  const seats: Record<string, Id<"memberships">> = {};
  for (const [userId, role] of Object.entries({ olivia: "owner", adam: "admin", alice: "member", bob: "member" } as const)) {
    seats[userId] = await t.run((ctx) =>
      ctx.db.insert("memberships", {
        workspaceId: acme, userId, email: `${userId}@acme.test`, role, status: "active", createdAt: now, updatedAt: now,
      }),
    );
  }
  const agent = await as("alice").mutation(api.agents.createAgent, recipe);
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", { userId: "alice", title: "Cooler", createdAt: now, updatedAt: now, agentId: agent }),
  );
  const turn = (enabled: boolean) =>
    as("olivia").mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: acme, expectedActorUserId: "olivia",
      targetMembershipId: seats.alice!, targetUserId: "alice", module: "agents", enabled,
    });
  /** The agent the chat's next reply runs as. */
  const runsAs = async () => {
    const { streamId } = await as("alice").mutation(api.messages.sendUserMessage, { threadId, content: "It's at 50F." });
    const { agent: active } = await t.query(internal.inference.getRequestForStream, { streamId, userId: "alice" });
    await t.run(async (ctx) => {
      const reply = await ctx.db.query("messages").withIndex("by_stream_id", (q) => q.eq("streamId", streamId)).unique();
      await ctx.db.patch(reply!._id, { status: "complete" });
    });
    return active?.name ?? null;
  };
  return { t, as, acme, agent, threadId, turn, runsAs };
}

for (const mode of ["public", "invite_only"] as const) {
  describe(`Agents turned off for a member (${mode})`, () => {
    beforeEach(() => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
      // Keeps the reply each send schedules from running.
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    test("they see no agents, and every change says who can turn it on", async () => {
      const { as, agent, threadId, turn } = await setup();
      const alice = as("alice");
      expect((await alice.query(api.agents.listAgents, {})).mine).toHaveLength(1);
      await turn(false);

      expect(await alice.query(api.agents.listAgents, {})).toEqual({ starters: [], mine: [] });
      for (const key of [agent, STARTER]) expect(await alice.query(api.agents.getAgent, { key })).toBeNull();
      const id = agent as Id<"agents">;
      const refused = {
        create: await refusal(alice.mutation(api.agents.createAgent, recipe)),
        update: await refusal(alice.mutation(api.agents.updateAgent, { id, ...recipe, name: "Renamed" })),
        remove: await refusal(alice.mutation(api.agents.removeAgent, { id })),
        switchChat: await refusal(alice.mutation(api.agents.setThreadAgent, { threadId, agentKey: STARTER })),
        clearChat: await refusal(alice.mutation(api.agents.setThreadAgent, { threadId, agentKey: null })),
        startAsStarter: await refusal(alice.mutation(api.messages.sendUserMessage, { content: "Hi", agentId: STARTER })),
        startAsOwn: await refusal(alice.mutation(api.messages.sendUserMessage, { content: "Hi", agentId: agent })),
      };
      expect(refused).toEqual(Object.fromEntries(Object.keys(refused).map((name) => [name, OFF])));

      await turn(true);
      const [mine] = (await alice.query(api.agents.listAgents, {})).mine;
      expect(mine).toMatchObject({ key: agent, name: "Walk-in Watch" });
    });

    test("their chat carries on as the plain assistant, and has its agent back when it's on again", async () => {
      const { as, threadId, turn, runsAs } = await setup();
      const header = () => as("alice").query(api.agents.threadAgent, { threadId });
      expect([await runsAs(), (await header())?.name]).toEqual(["Walk-in Watch", "Walk-in Watch"]);
      await turn(false);
      expect([await runsAs(), await header()]).toEqual([null, null]);
      expect(await refusal(as("alice").mutation(api.messages.sendUserMessage, { content: "A new chat" }))).toBeNull();
      await turn(true);
      expect([await runsAs(), (await header())?.name]).toEqual(["Walk-in Watch", "Walk-in Watch"]);
    });

    test("nobody else is affected", async () => {
      const { t, as, acme, turn } = await setup();
      await turn(false);
      // Admins always have every module, whatever an old row says.
      await t.run(async (ctx) => {
        const row = { workspaceId: acme, orders: true, requests: true, updatedBy: "olivia", updatedAt: Date.now() };
        await ctx.db.insert("workspaceModules", { ...row, userId: "adam", agents: false });
        // Saved before Agents had a switch.
        await ctx.db.insert("workspaceModules", { ...row, userId: "bob", orders: false });
      });
      const starters = async (client: { query: ReturnType<typeof as>["query"] }) =>
        (await client.query(api.agents.listAgents, {})).starters.length;
      for (const userId of ["olivia", "adam", "bob"]) {
        expect([userId, await starters(as(userId))]).toEqual([userId, 4]);
        expect(await refusal(as(userId).mutation(api.agents.createAgent, recipe))).toBeNull();
      }
      // In invite only mode nobody gets this far without a seat.
      if (mode === "public") {
        expect(await starters(as("nadia"))).toBe(4);
        expect(await starters(t)).toBe(4);
      }
    });

    describe("an action their agent asked to take", () => {
      async function asked() {
        const s = await setup();
        const call = await s.t.run(async (ctx) => {
          const now = Date.now();
          const assistantId = await ctx.db.insert("messages", {
            threadId: s.threadId, userId: "alice", role: "assistant", content: "", createdAt: now, updatedAt: now,
            status: "complete", phases: [{ kind: "mcp", pending: true, contentOffset: 12 }],
          });
          const serverId = await ctx.db.insert("mcpServers", {
            userId: "alice", name: "Work Orders", url: "https://orders.example.com/mcp", enabled: true, createdAt: now, updatedAt: now,
          });
          return { assistantId, serverId, serverRevision: await mcpServerRevision((await ctx.db.get(serverId))!) };
        });
        const action = {
          userId: "alice", threadId: s.threadId, agentKey: s.agent, serverId: call.serverId,
          serverRevision: call.serverRevision, tool: "create_work_order", arguments: '{"site":"Main St"}',
        };
        const ask = async (args = action.arguments) =>
          (await s.t.mutation(internal.agentApprovals.requestApproval, {
            ...action, arguments: args, integration: "Work Orders", assistantId: call.assistantId,
          })) as Id<"agentApprovals">;
        const approvalId = await ask();
        const approve = () =>
          s.as("alice").mutation(api.agentApprovals.decideApproval, { approvalId, decision: "approved" });
        const use = () => s.t.mutation(internal.agentApprovals.consumeApproval, { ...action, approvalId });
        const stillBound = () => s.t.mutation(internal.agentApprovals.approvalStillBound, { approvalId, userId: "alice" });
        const row = () => s.t.run((ctx) => ctx.db.get(approvalId));
        const cards = async () => (await s.t.run((ctx) => ctx.db.query("agentApprovals").collect())).length;
        return { ...s, ask, approve, use, stillBound, row, cards };
      }

      test("goes out while Agents is on", async () => {
        const { approve, use, stillBound } = await asked();
        await approve();
        expect(await use()).not.toBeNull();
        expect(await stillBound()).toBeNull();
      });

      test("isn't put to them if it's turned off while the agent is still replying", async () => {
        const { turn, ask, cards } = await asked();
        await ask('{"site":"Oak Ave"}');
        expect(await cards()).toBe(2);
        await turn(false);
        expect(await refusal(ask('{"site":"Elm St"}'))).not.toBeNull();
        expect(await cards()).toBe(2);
      });

      test("is cancelled if they approve it after it was turned off", async () => {
        const { turn, approve, use, row } = await asked();
        await turn(false);
        await refusal(approve());
        expect(await use()).toBeNull();
        expect((await row())?.status).not.toBe("approved");
      });

      test("doesn't go out if it's turned off after they approved it", async () => {
        const { turn, approve, use } = await asked();
        await approve();
        await turn(false);
        expect(await use()).toBeNull();
      });

      test("is stopped if it's turned off just before the call leaves", async () => {
        const { turn, approve, use, stillBound } = await asked();
        await approve();
        await use();
        await turn(false);
        expect(await stillBound()).toBe(
          "This agent has changed or isn't available any more. Ask again if you still want it.",
        );
      });
    });
  });
}
