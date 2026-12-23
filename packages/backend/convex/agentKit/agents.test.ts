/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { APPROVAL_TTL_MS } from "../agentApprovals";

const modules = import.meta.glob("/convex/**/*.ts");

const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};
const bob = {
  subject: "bob",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|bob",
};

const recipe = {
  name: "Walk-in Watch",
  description: "Keeps an eye on the walk-in cooler.",
  instructions: "Help with walk-in cooler problems. Ask before acting.",
  tools: { builtin: ["fes_directory" as const], integrations: ["Work Orders"] },
  skills: [],
  permissions: { mode: "ask_before_actions" as const },
  trigger: { kind: "chat" as const },
};

async function seedThread(t: ReturnType<typeof convexTest>, userId: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId,
      title: "Cooler",
      createdAt: now,
      updatedAt: now,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId,
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      status: "complete",
      phases: [{ kind: "mcp", pending: true, contentOffset: 12 }],
    });
    return { threadId, assistantId };
  });
}

describe("starter agents", () => {
  test("all four starters are listed, even signed out", async () => {
    const t = convexTest(schema, modules);
    const { starters, mine } = await t.query(api.agents.listAgents, {});
    expect(starters.map((agent) => agent.name)).toEqual([
      "Equipment Help",
      "Find Service",
      "Warranty Check",
      "Parts Finder",
    ]);
    expect(mine).toEqual([]);
    for (const agent of starters) {
      expect(agent.source).toBe("starter");
      expect(agent.key.startsWith("starter:")).toBe(true);
      expect(agent.permissions.mode).toBe("read_only");
    }
  });

  test("starters are code, not rows", async () => {
    const t = convexTest(schema, modules);
    await t.withIdentity(alice).query(api.agents.listAgents, {});
    const rows = await t.run((ctx) => ctx.db.query("agents").collect());
    expect(rows).toEqual([]);
  });
});

describe("agent ownership", () => {
  test("only the owner sees, edits, runs or deletes an agent", async () => {
    const t = convexTest(schema, modules);
    const id = await t.withIdentity(alice).mutation(api.agents.createAgent, recipe);

    const aliceList = await t.withIdentity(alice).query(api.agents.listAgents, {});
    expect(aliceList.mine.map((agent) => agent.name)).toEqual(["Walk-in Watch"]);
    const bobList = await t.withIdentity(bob).query(api.agents.listAgents, {});
    expect(bobList.mine).toEqual([]);

    expect(await t.withIdentity(bob).query(api.agents.getAgent, { key: id })).toBeNull();
    await expect(
      t.withIdentity(bob).mutation(api.agents.updateAgent, { id, ...recipe, name: "Mine now" }),
    ).rejects.toThrow(/doesn't exist/);
    await expect(
      t.withIdentity(bob).mutation(api.agents.removeAgent, { id }),
    ).rejects.toThrow(/doesn't exist/);

    const { threadId: bobThread } = await seedThread(t, "bob");
    await expect(
      t.withIdentity(bob).mutation(api.agents.setThreadAgent, {
        threadId: bobThread,
        agentKey: id,
      }),
    ).rejects.toThrow(/doesn't exist/);

    await t.withIdentity(alice).mutation(api.agents.updateAgent, {
      id,
      ...recipe,
      name: "Walk-in Watch 2",
    });
    expect(
      (await t.withIdentity(alice).query(api.agents.getAgent, { key: id }))?.name,
    ).toBe("Walk-in Watch 2");
    await t.withIdentity(alice).mutation(api.agents.removeAgent, { id });
    expect(await t.withIdentity(alice).query(api.agents.getAgent, { key: id })).toBeNull();
  });

  test("signed-out callers cannot create agents", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.agents.createAgent, recipe)).rejects.toThrow(/Sign in/);
  });

  test("bad recipes are rejected with a readable reason", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(alice).mutation(api.agents.createAgent, { ...recipe, name: "  " }),
    ).rejects.toThrow(/name/);
    await expect(
      t.withIdentity(alice).mutation(api.agents.createAgent, {
        ...recipe,
        trigger: { kind: "text_message" },
      }),
    ).rejects.toThrow(/coming soon/);
  });

  test("a chat runs as a starter or the owner's agent, and only in the owner's chat", async () => {
    const t = convexTest(schema, modules);
    const { threadId } = await seedThread(t, "alice");
    await t.withIdentity(alice).mutation(api.agents.setThreadAgent, {
      threadId,
      agentKey: "starter:find-service",
    });
    expect(
      await t.withIdentity(alice).query(api.agents.threadAgent, { threadId }),
    ).toMatchObject({ name: "Find Service", source: "starter", mode: "read_only" });
    expect(await t.withIdentity(bob).query(api.agents.threadAgent, { threadId })).toBeNull();

    await expect(
      t.withIdentity(bob).mutation(api.agents.setThreadAgent, {
        threadId,
        agentKey: "starter:parts-finder",
      }),
    ).rejects.toThrow(/Chat not found/);
    await expect(
      t.withIdentity(alice).mutation(api.agents.setThreadAgent, {
        threadId,
        agentKey: "starter:nope",
      }),
    ).rejects.toThrow(/doesn't exist/);

    await t.withIdentity(alice).mutation(api.agents.setThreadAgent, {
      threadId,
      agentKey: null,
    });
    expect(await t.withIdentity(alice).query(api.agents.threadAgent, { threadId })).toBeNull();
  });

  test("a deleted agent stops applying to its chats", async () => {
    const t = convexTest(schema, modules);
    const id = await t.withIdentity(alice).mutation(api.agents.createAgent, recipe);
    const { threadId } = await seedThread(t, "alice");
    await t.withIdentity(alice).mutation(api.agents.setThreadAgent, { threadId, agentKey: id });
    await t.withIdentity(alice).mutation(api.agents.removeAgent, { id });
    expect(await t.withIdentity(alice).query(api.agents.threadAgent, { threadId })).toBeNull();
  });
});

describe("approval gate ledger", () => {
  // Approving schedules the follow-up turn; fake timers keep that scheduled
  // work (which needs the streaming component) from firing mid-test.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const action = {
    integration: "Work Orders",
    tool: "create_work_order",
    arguments: '{"site":"Main St","summary":"Walk-in at 50F"}',
  };

  async function setup() {
    const t = convexTest(schema, modules);
    const agentId = await t.withIdentity(alice).mutation(api.agents.createAgent, recipe);
    const { threadId, assistantId } = await seedThread(t, "alice");
    const approvalId: Id<"agentApprovals"> = await t.mutation(
      internal.agentApprovals.requestApproval,
      { userId: "alice", threadId, assistantId, agentKey: agentId, ...action },
    );
    return { t, threadId, assistantId, approvalId };
  }

  test("a request puts an approval card where the pending tool chip was", async () => {
    const { t, assistantId, approvalId } = await setup();
    const message = await t.run((ctx) => ctx.db.get(assistantId));
    expect(message?.phases).toEqual([
      {
        kind: "approval",
        approvalId,
        agentName: "Walk-in Watch",
        server: "Work Orders",
        tool: "create_work_order",
        arguments: action.arguments,
        contentOffset: 12,
      },
    ]);
  });

  test("nothing runs until the owner approves, and one approval runs one call", async () => {
    const { t, threadId, assistantId, approvalId } = await setup();
    const consume = () =>
      t.mutation(internal.agentApprovals.consumeApproval, {
        userId: "alice",
        threadId,
        ...action,
      });

    expect(await consume()).toBe(false);
    await expect(
      t.withIdentity(bob).mutation(api.agentApprovals.decideApproval, {
        approvalId,
        decision: "approved",
      }),
    ).rejects.toThrow(/doesn't exist/);
    expect(await consume()).toBe(false);

    await t.withIdentity(alice).mutation(api.agentApprovals.decideApproval, {
      approvalId,
      decision: "approved",
    });
    const card = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.[0];
    expect(card).toMatchObject({ kind: "approval", decision: "approved" });

    // A different call, even on the same tool, is not covered.
    expect(
      await t.mutation(internal.agentApprovals.consumeApproval, {
        userId: "alice",
        threadId,
        ...action,
        arguments: '{"site":"Elm St","summary":"Walk-in at 50F"}',
      }),
    ).toBe(false);
    // Someone else's turn in the same thread id cannot use it either.
    expect(
      await t.mutation(internal.agentApprovals.consumeApproval, {
        userId: "bob",
        threadId,
        ...action,
      }),
    ).toBe(false);

    expect(await consume()).toBe(true);
    expect(await consume()).toBe(false);
    await expect(
      t.withIdentity(alice).mutation(api.agentApprovals.decideApproval, {
        approvalId,
        decision: "denied",
      }),
    ).rejects.toThrow(/already answered/);
  });

  test("a denied request never runs", async () => {
    const { t, threadId, approvalId } = await setup();
    await t.withIdentity(alice).mutation(api.agentApprovals.decideApproval, {
      approvalId,
      decision: "denied",
    });
    expect(
      await t.mutation(internal.agentApprovals.consumeApproval, {
        userId: "alice",
        threadId,
        ...action,
      }),
    ).toBe(false);
  });

  test("an approval expires", async () => {
    const { t, threadId, approvalId } = await setup();
    await t.withIdentity(alice).mutation(api.agentApprovals.decideApproval, {
      approvalId,
      decision: "approved",
    });
    expect(
      await t.mutation(internal.agentApprovals.consumeApproval, {
        userId: "alice",
        threadId,
        ...action,
        now: Date.now() + APPROVAL_TTL_MS + 1000,
      }),
    ).toBe(false);
  });
});
