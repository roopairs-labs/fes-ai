/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* The apps and skills tagged with "@" in a chat, once it is locked. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const SEALED = "wlk1.aXY.c2VhbGVk";
const LOCK = {
  version: 1,
  salt: "c2FsdA",
  iterations: 1,
  passwordWrapped: "aXY.d3JhcA",
  recoveryWrapped: "aXY.d3JhcA",
};

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** A finished chat whose question tags one app and one skill. */
async function taggedChat(t: T) {
  return await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "ann",
      name: "Tracker",
      url: "https://tracker.example.test/mcp",
      enabled: true,
      ...at,
    });
    const skillId = await ctx.db.insert("skills", {
      userId: "ann",
      name: "Rounds",
      description: "Walk the kitchen.",
      instructions: "Start at the walk-in.",
      enabled: true,
      ...at,
    });
    const installId = await ctx.db.insert("skillInstalls", { userId: "ann", skillId, enabled: true, ...at });
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Walk-in cooler", ...at });
    const row = { threadId, userId: "ann", ...at };
    await ctx.db.insert("messages", {
      ...row,
      role: "user",
      content: "Why is it warm?",
      integrations: [{ serverId, name: "Tracker" }],
      skills: [{ installId, name: "Rounds" }],
    });
    await ctx.db.insert("messages", { ...row, role: "assistant", content: "Check the fan.", status: "complete" });
    return threadId;
  });
}

const rows = (t: T, threadId: Id<"threads">) =>
  t.run((ctx) =>
    ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect(),
  );

async function lock(t: T, threadId: Id<"threads">) {
  await t.withIdentity(ANN).mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: LOCK,
    lockedTitle: SEALED,
    bodies: (await rows(t, threadId)).map(({ _id, updatedAt }) => ({ messageId: _id, updatedAt, content: SEALED })),
  });
}

const nameOf = ({ name }: { name: string }) => name;

/** The tags on the question, as the chat's page gets it. */
async function tagsOnPage(t: T, threadId: Id<"threads">) {
  const { page } = await t
    .withIdentity(ANN)
    .query(api.messages.listPage, { threadId, paginationOpts: { numItems: 20, cursor: null } });
  const question = page.find((message) => message.role === "user")!;
  if ("viewer" in question) throw new Error("Expected the owner's own page.");
  return { apps: question.integrations?.map(nameOf), skills: question.skills?.map(nameOf) };
}

describe("apps and skills tagged in a chat", () => {
  test("show while it is open", async () => {
    const t = setup();
    const threadId = await taggedChat(t);
    expect(await tagsOnPage(t, threadId)).toEqual({ apps: ["Tracker"], skills: ["Rounds"] });
  });

  test("leave with the lock", async () => {
    const t = setup();
    const threadId = await taggedChat(t);
    await lock(t, threadId);
    const saved = await rows(t, threadId);
    expect(saved.map(({ content }) => content)).toEqual([SEALED, SEALED]);
    expect(saved.every(({ integrations, skills }) => !integrations && !skills)).toBe(true);
    expect(await tagsOnPage(t, threadId)).toEqual({ apps: undefined, skills: undefined });
  });

  test("don't show in a chat that was locked with them", async () => {
    const t = setup();
    const threadId = await taggedChat(t);
    const [question] = await rows(t, threadId);
    await lock(t, threadId);
    await t.run((ctx) =>
      ctx.db.patch(question!._id, { integrations: question!.integrations, skills: question!.skills }),
    );
    expect(await tagsOnPage(t, threadId)).toEqual({ apps: undefined, skills: undefined });
  });
});
