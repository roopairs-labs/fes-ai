/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { createDocumentBody, createHtmlBody } from "../artifactContent";
import schema from "../schema";

/* FES_CHAT_OWNER_NEEDS_SEAT: whether a chat's own person keeps opening it
   once they have no seat in its company. Off by default. mo works at Acme,
   makes a chat, and then moves to Beta or is removed. Every way mo can open or
   carry on that chat is tried below. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const PAGE = { numItems: 10, cursor: null };
const LOCK = { version: 1, salt: "salt", iterations: 1, passwordWrapped: "a.b", recoveryWrapped: "c.d" };
const BINDING = { integration: "Field Mail", tool: "list_jobs", categoryField: "site" };

async function addSeat(ctx: MutationCtx, workspaceId: Id<"workspaces">, userId: string) {
  return await ctx.db.insert("memberships", {
    workspaceId, userId, email: `${userId}@example.test`, role: "member", status: "active", createdAt: 1, updatedAt: 1,
  });
}

/** mo's chat, made while at Acme, with everything a chat can hold. */
async function world() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const seeded = await t.run(async (ctx) => {
    const company = (name: string) =>
      ctx.db.insert("workspaces", { name, ownerUserId: "ann", createdAt: 1, kind: "company" });
    const acme = await company("Acme");
    const beta = await company("Beta");
    const seat = await addSeat(ctx, acme, "mo");
    return { acme, beta, seat };
  });
  const mo = t.withIdentity(as("mo"));
  const sent = (await mo.mutation(api.messages.sendUserMessage, { content: "Check the walk-in" })) as {
    threadId: Id<"threads">;
    assistantId: Id<"messages">;
    streamId: string;
  };
  const { threadId, assistantId } = sent;
  const files = await t.run(async (ctx) => {
    const now = Date.now();
    const documentId = await ctx.db.insert("documents", {
      threadId, userId: "mo", title: "Checklist", contentId: await createDocumentBody(ctx as MutationCtx, "Check the fan"),
      hasContent: true, format: "markdown", status: "complete", shortId: "mo-document", updatedAt: now,
    });
    const htmlId = await ctx.db.insert("htmlArtifacts", {
      threadId, userId: "mo", kind: "full", title: "Chart", contentId: await createHtmlBody(ctx as MutationCtx, "<p>Fan</p>"),
      hasContent: true, status: "complete", shortId: "mo-visual", updatedAt: now, bindings: [{ id: "jobs", integration: "Field Mail", tool: "list_jobs" }],
    });
    await ctx.db.patch(assistantId, {
      phases: [
        {
          kind: "chart",
          chart: { type: "bar", title: "Jobs", series: [{ name: "Jobs", values: [1] }], format: "number", binding: BINDING },
        },
      ],
    });
    return { documentId, htmlId };
  });
  const folderId = (await mo.mutation(api.folders.createFolder, { name: "Kitchen" })) as Id<"folders">;
  await mo.mutation(api.threads.setFolder, { threadId, folderId });
  await mo.mutation(api.threads.setPinned, { threadId, pinned: true });
  const { shareId } = await mo.mutation(api.threads.shareThread, { threadId });
  return { t, mo, ...seeded, ...sent, ...files, folderId, shareId: shareId as string };
}
type World = Awaited<ReturnType<typeof world>>;

const moveToBeta = ({ t, seat, beta }: World) =>
  t.run(async (ctx) => {
    await ctx.db.patch(seat, { status: "removed" });
    await addSeat(ctx, beta, "mo");
  });
const remove = ({ t, seat }: World) => t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));

/** Whether each way of opening or carrying on the chat still works. */
async function opens(w: World): Promise<Record<string, boolean>> {
  const { t, mo, threadId, assistantId, streamId, documentId, htmlId, folderId } = w;
  const lists = (rows: unknown) => JSON.stringify(rows).includes(threadId);
  const found = async (run: () => Promise<unknown>) => {
    try {
      const answer = await run();
      return answer !== null && answer !== false && !(Array.isArray(answer) && answer.length === 0);
    } catch {
      return false;
    }
  };
  const tries: Record<string, () => Promise<unknown>> = {
    "sidebar, old tabs": async () => lists(await mo.query(api.threads.listForCurrentUser, {})),
    sidebar: async () => lists(await mo.query(api.threads.listPage, { paginationOpts: PAGE })),
    pinned: async () => lists(await mo.query(api.threads.listPinnedForCurrentUser, {})),
    folder: async () => lists(await mo.query(api.threads.listFolderPage, { folderId, paginationOpts: PAGE })),
    summary: () => mo.query(api.threads.getForCurrentUser, { threadId }),
    "address bar": () => mo.query(api.threads.existsForCurrentUser, { threadId }),
    "several by id": () => mo.query(api.threads.getManyForCurrentUser, { threadIds: [threadId] }),
    "title search": () => mo.query(api.threads.searchTitles, { query: "walk-in" }),
    spinners: () => mo.query(api.threads.runningThreadIds, {}),
    "files menu": async () => (await mo.query(api.threads.getThreadArtifacts, { threadId })).documents,
    transcript: () => mo.query(api.messages.listPage, { threadId, paginationOpts: PAGE }),
    "transcript, old tabs": () => mo.query(api.messages.listForThread, { threadId }),
    attachments: () => mo.query(api.messages.listAttachmentsPage, { threadId, paginationOpts: PAGE }),
    "live reply": () => mo.query(api.messages.getStreamBody, { streamId }),
    "queued messages": async () => [await mo.query(api.messageQueue.listForThread, { threadId })],
    document: () => mo.query(api.documents.getDocument, { documentId }),
    "document link": () => mo.mutation(api.documents.ensureDocumentShareId, { documentId }),
    "document edit": () => mo.mutation(api.documents.updateDocumentContent, { documentId, content: "Mine" }),
    visual: () => mo.query(api.html.getHtmlArtifact, { htmlId, sandboxedPreview: true }),
    "deep search": () => mo.query(api.historySearch.deepSearch, { query: "walk-in" }),
    "search by the model": () => t.query(internal.historySearch.searchMessages, { userId: "mo", query: "walk-in" }),
    "memory search titles": async () =>
      lists(await t.query(internal.historySearch.resolveThreadTitles, { userId: "mo", threadIds: [threadId] })),
    "memory sources": async () =>
      lists(await t.query(internal.userMemory.threadTitlesForSources, { userId: "mo", threadIds: [threadId] })),
    "memory indexing": () => t.query(internal.memoryIndex.getThreadTranscript, { threadId, userId: "mo" }),
    "live visual data": () => t.query(internal.artifactData.artifactBindings, { htmlId, userId: "mo" }),
    "live chart data": () => t.query(internal.artifactData.chartBinding, { messageId: assistantId, phaseIndex: 0, userId: "mo" }),
    compaction: () => t.query(internal.compaction.getThreadForCustomer, { threadId, customerId: "mo" }),
    rename: async () => [await mo.mutation(api.threads.updateThread, { threadId, title: "Walk-in" })],
    "queue a message": () => mo.mutation(api.messageQueue.enqueue, { threadId, content: "And the fan?" }),
    "copy to a new chat": () => mo.mutation(api.threads.branchThread, { threadId, messageId: assistantId }),
    "the reply's turn": () => t.mutation(internal.membership.turnAccess.endTurnIfAccessLost, { streamId, userId: "mo" }),
    "send another": () => mo.mutation(api.messages.sendUserMessage, { threadId, content: "Still there?" }),
    lock: async () => {
      const bodies = await t.run(async (ctx) => {
        const rows = await ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect();
        for (const row of rows) await ctx.db.patch(row._id, { status: "complete" });
        for (const queued of await ctx.db.query("queuedMessages").collect()) await ctx.db.delete(queued._id);
        return rows.map((row) => ({ messageId: row._id, updatedAt: row.updatedAt, content: "sealed" }));
      });
      await mo.mutation(api.lockedThreads.lockThread, { threadId, lock: LOCK, lockedTitle: "sealed", bodies });
      return true;
    },
    "delete, with undo": () =>
      mo.mutation(api.threadDeletion.start, { threadId, attempt: "a", pressedAt: Date.now(), clock: "laptop" }),
  };
  const answers: Record<string, boolean> = {};
  for (const [name, run] of Object.entries(tries)) answers[name] = await found(run);
  return answers;
}

const which = (answers: Record<string, boolean>, open: boolean) =>
  Object.keys(answers).filter((name) => answers[name] === open);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("switched off, as it is by default", () => {
  test.each([["moved", moveToBeta], ["removed", remove]])("someone %s still opens their chat", async (_, leave) => {
    const w = await world();
    await leave(w);
    expect(which(await opens(w), false)).toEqual([]);
  });

  test("only exactly \"on\" switches it on", async () => {
    vi.stubEnv("FES_CHAT_OWNER_NEEDS_SEAT", "ON");
    const w = await world();
    await moveToBeta(w);
    expect(await w.mo.query(api.threads.existsForCurrentUser, { threadId: w.threadId })).toBe(true);
  });
});

describe("switched on", () => {
  beforeEach(() => vi.stubEnv("FES_CHAT_OWNER_NEEDS_SEAT", "on"));

  test("someone still seated opens their chat every way", async () => {
    const w = await world();
    expect(which(await opens(w), false)).toEqual([]);
  });

  test.each(["public", "invite_only"])("someone who moved company opens it no way (%s)", async (mode) => {
    const w = await world();
    await moveToBeta(w);
    vi.stubEnv("FES_ACCESS_MODE", mode);
    expect(which(await opens(w), true)).toEqual([]);
  });

  test("someone removed opens it no way", async () => {
    const w = await world();
    await remove(w);
    expect(which(await opens(w), true)).toEqual([]);
  });

  test("a personal chat stays theirs wherever they go", async () => {
    const w = await world();
    await w.t.run((ctx) => ctx.db.patch(w.threadId, { workspaceId: undefined }));
    await moveToBeta(w);
    expect(which(await opens(w), false)).toEqual([]);
  });

  test("links they made still open, as share links ignore the company", async () => {
    const w = await world();
    await moveToBeta(w);
    for (const who of ["mo", "ann"]) {
      const reader = w.t.withIdentity(as(who));
      expect(await reader.query(api.threads.getSharedThread, { shareId: w.shareId }), who).not.toBeNull();
      expect(await reader.query(api.documents.getSharedDocument, { shortId: "mo-document" }), who).not.toBeNull();
      expect(await reader.query(api.html.getSharedArtifact, { shortId: "mo-visual" }), who).not.toBeNull();
    }
  });
});
