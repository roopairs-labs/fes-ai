/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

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

  test("a save from an older copy is refused, so it can't undo a newer one", async () => {
    const t = convexTest(schema, modules).withIdentity(alice);
    const id = await t.mutation(api.agents.createAgent, recipe);
    await t.run((ctx) => ctx.db.patch(id, { updatedAt: 1 }));
    const opened = { id, ...recipe, expectedUpdatedAt: 1 };
    const saved = () => t.query(api.agents.getAgent, { key: id });

    await t.mutation(api.agents.updateAgent, { ...opened, instructions: "Newer." });
    await expect(
      t.mutation(api.agents.updateAgent, { ...opened, name: "Renamed" }),
    ).rejects.toThrow(/changed since you opened it/);
    expect(await saved()).toMatchObject({ name: recipe.name, instructions: "Newer." });

    // A tab loaded before versions were sent can still save.
    await t.mutation(api.agents.updateAgent, { id, ...recipe, name: "Renamed" });
    expect(await saved()).toMatchObject({ name: "Renamed" });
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

describe("branching a chat", { timeout: 30_000 }, () => {
  // Fake timers keep the reply each send schedules from running.
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  async function setup() {
    const t = convexTest(schema, modules);
    streaming.register(t);
    const asAlice = t.withIdentity(alice);
    const { threadId, assistantId } = await seedThread(t, "alice");
    /** Branch the chat and send in the copy: the agent its header shows, and
     *  the one its next reply runs as. */
    const branch = async () => {
      const copy = await asAlice.mutation(api.threads.branchThread, {
        threadId,
        messageId: assistantId,
      });
      const sent = await asAlice.mutation(api.messages.sendUserMessage, {
        threadId: copy.threadId,
        content: "And the freezer?",
      });
      const turn = await t.query(internal.inference.getRequestForStream, {
        streamId: sent.streamId,
        userId: "alice",
      });
      return {
        shown: await asAlice.query(api.agents.threadAgent, { threadId: copy.threadId }),
        runsAs: turn.agent,
      };
    };
    return { asAlice, threadId, branch };
  }

  test("the copy keeps running as the same agent", async () => {
    const { asAlice, threadId, branch } = await setup();
    const own = await asAlice.mutation(api.agents.createAgent, recipe);
    for (const agentKey of ["starter:warranty-check", own]) {
      await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey });
      const { shown, runsAs } = await branch();
      expect(shown?.key).toBe(agentKey);
      expect(runsAs).toEqual(await asAlice.query(api.agents.getAgent, { key: agentKey }));
    }
  });

  test("a plain chat's copy stays plain, and so does one whose agent was deleted", async () => {
    const { asAlice, threadId, branch } = await setup();
    expect(await branch()).toEqual({ shown: null, runsAs: null });
    const id = await asAlice.mutation(api.agents.createAgent, recipe);
    await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey: id });
    await asAlice.mutation(api.agents.removeAgent, { id });
    expect(await branch()).toEqual({ shown: null, runsAs: null });
  });
});
