/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

/* Every new ordinary chat records the company of the person's active seat
   (threads.workspaceId). Acme and Beta are two companies; mo moved from Acme
   to Beta, rex was removed from Acme and nel never had a seat. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

const LOCK = { version: 1, salt: "salt", iterations: 1, passwordWrapped: "a.b", recoveryWrapped: "c.d" };
const SEATS = [
  ["Acme", "ann", "owner", "active"],
  ["Acme", "cat", "member", "active"],
  ["Acme", "mo", "member", "removed"],
  ["Acme", "rex", "member", "removed"],
  ["Beta", "gus", "owner", "active"],
  ["Beta", "mo", "member", "active"],
] as const;

async function world() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const companies = await t.run(async (ctx) => {
    const now = Date.now();
    const ids = {} as Record<"Acme" | "Beta", Id<"workspaces">>;
    for (const [company, userId, role, status] of SEATS) {
      ids[company] ??= await ctx.db.insert("workspaces", { name: company, ownerUserId: userId, createdAt: now, kind: "company" });
      await ctx.db.insert("memberships", {
        workspaceId: ids[company], userId, email: `${userId}@example.test`, role, status, createdAt: now, updatedAt: now,
      });
    }
    return ids;
  });
  return { t, ...companies };
}
type World = Awaited<ReturnType<typeof world>>;

const send = async ({ t }: World, who: string, extra: Record<string, unknown> = {}) =>
  (await t.withIdentity(as(who)).mutation(api.messages.sendUserMessage, { content: "Check the walk-in", ...extra })) as {
    threadId: Id<"threads">;
    userMessageId: Id<"messages">;
  };

const chat = async ({ t }: World, threadId: Id<"threads">) => (await t.run((ctx) => ctx.db.get(threadId)))!;

/** A chat from before companies were recorded. */
async function oldChat({ t }: World, userId: string, fields: Partial<Doc<"threads">> = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now() - 60_000;
    const threadId = await ctx.db.insert("threads", {
      userId, title: "Ice machine", titleStatus: "ready", createdAt: now, updatedAt: now, ...fields,
    });
    const messageId = await ctx.db.insert("messages", {
      threadId, userId, role: "user", content: "It stopped dropping ice", createdAt: now, updatedAt: now,
    });
    return { threadId, messageId };
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe.each(["invite_only", "public"])("a new chat's company (%s)", (mode) => {
  beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", mode));

  test("is the sender's active seat", async () => {
    const w = await world();
    const expected = { ann: w.Acme, cat: w.Acme, mo: w.Beta, gus: w.Beta };
    for (const [who, workspaceId] of Object.entries(expected)) {
      expect((await chat(w, (await send(w, who)).threadId)).workspaceId, who).toBe(workspaceId);
    }
  });

  test("is never what the browser says", async () => {
    const w = await world();
    await expect(send(w, "ann", { workspaceId: w.Beta })).rejects.toThrow("workspaceId");
  });

  test("is left off an incognito chat", async () => {
    const w = await world();
    const { threadId } = await send(w, "ann", { incognito: true });
    expect(await chat(w, threadId)).not.toHaveProperty("workspaceId");
  });

  test("is left off a chat that starts locked", async () => {
    const w = await world();
    const { threadId } = await w.t.withIdentity(as("ann")).mutation(api.lockedThreads.createLockedThread, { lock: LOCK });
    expect(await chat(w, threadId)).not.toHaveProperty("workspaceId");
  });
});

test("someone with no seat gets a chat with no company", async () => {
  const w = await world();
  for (const who of ["nel", "rex"]) {
    expect(await chat(w, (await send(w, who)).threadId), who).not.toHaveProperty("workspaceId");
  }
});

test("locking a chat takes it out of the company, and unlocking doesn't put it back", async () => {
  const w = await world();
  const { threadId } = await w.t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, { content: "Payroll" });
  const ann = w.t.withIdentity(as("ann"));
  const rows = await w.t.run(async (ctx) => {
    const messages = await ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect();
    for (const row of messages) await ctx.db.patch(row._id, { status: "complete" });
    return messages.map((row) => ({ messageId: row._id, updatedAt: row.updatedAt }));
  });

  await ann.mutation(api.lockedThreads.lockThread, {
    threadId, lock: LOCK, lockedTitle: "sealed", bodies: rows.map((row) => ({ ...row, content: "sealed" })),
  });
  expect(await chat(w, threadId)).not.toHaveProperty("workspaceId");

  const sealed = await w.t.run(async (ctx) => Promise.all(rows.map((row) => ctx.db.get(row.messageId))));
  await ann.mutation(api.lockedThreads.removeLock, {
    threadId,
    title: "Payroll",
    bodies: sealed.map((row) => ({ messageId: row!._id, updatedAt: row!.updatedAt, content: "open" })),
  });
  expect(await chat(w, threadId)).not.toHaveProperty("workspaceId");
});

describe("copies take the company of whoever copies", () => {
  test("a branch takes the seat held now, not the source's", async () => {
    const w = await world();
    const source = await oldChat(w, "mo", { workspaceId: w.Acme });
    const { threadId } = await w.t.withIdentity(as("mo")).mutation(api.threads.branchThread, source);
    expect((await chat(w, threadId)).workspaceId).toBe(w.Beta);
    expect((await chat(w, source.threadId)).workspaceId).toBe(w.Acme);
  });

  test("a branch by someone with no seat has none, whatever the source had", async () => {
    const w = await world();
    const source = await oldChat(w, "rex", { workspaceId: w.Acme });
    const { threadId } = await w.t.withIdentity(as("rex")).mutation(api.threads.branchThread, source);
    expect(await chat(w, threadId)).not.toHaveProperty("workspaceId");
  });

  test("a branch of an older chat is new, and the older one stays as it was", async () => {
    const w = await world();
    const source = await oldChat(w, "ann");
    const { threadId } = await w.t.withIdentity(as("ann")).mutation(api.threads.branchThread, source);
    expect((await chat(w, threadId)).workspaceId).toBe(w.Acme);
    expect(await chat(w, source.threadId)).not.toHaveProperty("workspaceId");
  });

  test("a copy of a shared chat takes the copier's company", async () => {
    const w = await world();
    await oldChat(w, "gus", { workspaceId: w.Beta, shareId: "gus-link" });
    const copies = { ann: w.Acme, gus: w.Beta, mo: w.Beta, nel: undefined };
    for (const [who, workspaceId] of Object.entries(copies)) {
      const { threadId } = await w.t.withIdentity(as(who)).mutation(api.threads.forkSharedThread, { shareId: "gus-link" });
      expect((await chat(w, threadId)).workspaceId, who).toBe(workspaceId);
    }
  });
});

test("an older chat never gains a company, whatever is done to it", async () => {
  const w = await world();
  const ann = w.t.withIdentity(as("ann"));
  const { threadId, messageId } = await oldChat(w, "ann");
  const folderId = await ann.mutation(api.folders.createFolder, { name: "Kitchen" });
  const steps: Record<string, () => Promise<unknown>> = {
    "a message sent in it": () => send(w, "ann", { threadId }),
    renamed: () => ann.mutation(api.threads.updateThread, { threadId, title: "Ice" }),
    retitled: () => ann.mutation(api.threads.regenerateTitle, { threadId }),
    pinned: () => ann.mutation(api.threads.setPinned, { threadId, pinned: true }),
    filed: () => ann.mutation(api.threads.setFolder, { threadId, folderId: folderId as Id<"folders"> }),
    "given a model": () => ann.mutation(api.threads.setModel, { threadId, model: "Fast" }),
    "given an agent": () => ann.mutation(api.agents.setThreadAgent, { threadId, agentKey: null }),
    "a message queued": () => ann.mutation(api.messageQueue.enqueue, { threadId, content: "And the bin?" }),
    shared: () => ann.mutation(api.threads.shareThread, { threadId }),
    unshared: () => ann.mutation(api.threads.unshareThread, { threadId }),
    branched: () => ann.mutation(api.threads.branchThread, { threadId, messageId }),
    "rolled back": () => ann.mutation(api.threads.rollbackToMessage, { threadId, messageId }),
  };
  for (const [step, run] of Object.entries(steps)) {
    await run();
    expect(await chat(w, threadId), step).not.toHaveProperty("workspaceId");
  }
});

describe("who reads a company's chat", () => {
  const OTHERS = { "a coworker": "cat", "another company": "gus", "someone removed": "rex", "someone who moved": "mo" };

  async function companyChat() {
    const w = await world();
    const { threadId } = await send(w, "ann");
    await w.t.run((ctx) => ctx.db.patch(threadId, { audience: "workspace" }));
    const read = (who: string) =>
      w.t.withIdentity(as(who)).query(api.messages.listForThread, { threadId }).then(
        (messages) => (messages as unknown[]).length,
        () => "refused",
      );
    return { ...w, threadId, read };
  }

  test("only its own person while audiences are off", async () => {
    const { read } = await companyChat();
    expect(await read("ann")).toBe(2);
    for (const [label, who] of Object.entries(OTHERS)) expect(await read(who), label).toBe("refused");
  });

  test("with audiences on, only someone seated in that company", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { read } = await companyChat();
    expect(await read("cat")).toBe(2);
    for (const who of ["gus", "rex", "mo", "nel"]) expect(await read(who), who).toBe("refused");
  });

  /* A link is something its owner chose to hand out, so the company on a chat
     doesn't change who opens it. */
  test("a share link still opens for another company, and can be continued", async () => {
    const { t, threadId } = await companyChat();
    const { shareId } = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId });
    for (const [label, who] of Object.entries(OTHERS)) {
      const page = await t.withIdentity(as(who)).query(api.threads.getSharedThread, { shareId });
      expect(page?.messages.length, label).toBeGreaterThan(0);
    }
    await expect(t.withIdentity(as("gus")).mutation(api.threads.forkSharedThread, { shareId })).resolves.toBeTruthy();
  });
});
