/// <reference types="vite/client" />
import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

/* What people do with their own chats: file them in folders, go back to an
   earlier message, branch and share. Also what a locked or incognito chat
   refuses. Ann and Cat work at the same company. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://chats.test";
const NOW = { createdAt: 1, updatedAt: 1 };
const streams = new PersistentTextStreaming(components.persistentTextStreaming);
const LOCK: Doc<"threads">["lock"] = {
  version: 1,
  salt: "salt",
  iterations: 1,
  passwordWrapped: "iv.password",
  recoveryWrapped: "iv.recovery",
};

type ChatId = Id<"threads">;
type Role = Doc<"messages">["role"];
type Phase = NonNullable<Doc<"messages">["phases"]>[number];

async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  await t.run(async (ctx) => {
    const acme = { name: "Acme HVAC", ownerUserId: "ann", createdAt: 1, kind: "company" as const };
    const workspaceId = await ctx.db.insert("workspaces", acme);
    const seat = { workspaceId, status: "active" as const, ...NOW };
    await ctx.db.insert("memberships", { ...seat, userId: "ann", email: "ann@example.test", role: "owner" });
    await ctx.db.insert("memberships", { ...seat, userId: "cat", email: "cat@example.test", role: "member" });
  });
  const as = (subject: string) =>
    t.withIdentity({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

  /** One of Ann's chats. */
  const chat = (fields: Partial<Doc<"threads">> = {}) =>
    t.run((ctx) => ctx.db.insert("threads", { userId: "ann", title: "Walk-in cooler", ...NOW, ...fields }));
  let clock = 1;
  /** Adds the next message to a chat. */
  const say = (threadId: ChatId, role: Role, content: string, fields: Partial<Doc<"messages">> = {}) => {
    clock += 1;
    const settled = role === "assistant" ? { status: "complete" as const } : {};
    const row = { threadId, userId: "ann", role, content, createdAt: clock, updatedAt: clock };
    return t.run((ctx) => ctx.db.insert("messages", { ...row, ...settled, ...fields }));
  };
  /** Adds a finished document or page to a chat. */
  const finished = { userId: "ann", status: "complete" as const, updatedAt: 1 };
  const document = (threadId: ChatId, title: string, fields: Partial<Doc<"documents">> = {}) =>
    t.run((ctx) => ctx.db.insert("documents", { ...finished, threadId, title, content: "Check the fan.", ...fields }));
  const page = (threadId: ChatId, title: string, fields: Partial<Doc<"htmlArtifacts">> = {}) =>
    t.run((ctx) =>
      ctx.db.insert("htmlArtifacts", { ...finished, threadId, title, kind: "full", content: "<p>Fan</p>", ...fields }),
    );
  return { t, ann: as("ann"), cat: as("cat"), chat, say, document, page };
}
type World = Awaited<ReturnType<typeof setup>>;

const documentCard = (documentId: Id<"documents">): Phase => ({ kind: "document", op: "create", ok: true, documentId });
const pageCard = (htmlId: Id<"htmlArtifacts">): Phase => ({ kind: "html", op: "create", ok: true, mode: "full", htmlId });

describe("folders", () => {
  test("a chat goes into a folder, on to another one, and back out", async () => {
    const { ann, chat } = await setup();
    const threadId = await chat();
    const quotes = await ann.mutation(api.folders.createFolder, { name: "Quotes" });
    const repairs = await ann.mutation(api.folders.createFolder, { name: "Repairs" });
    const countIn = async (folderId: Id<"folders">) => {
      const paginationOpts = { numItems: 10, cursor: null };
      return (await ann.query(api.threads.listFolderPage, { folderId, paginationOpts })).page.length;
    };
    const move = async (folderId: Id<"folders"> | null) => {
      await ann.mutation(api.threads.setFolder, { threadId, folderId });
      return { quotes: await countIn(quotes), repairs: await countIn(repairs) };
    };

    expect(await move(quotes)).toEqual({ quotes: 1, repairs: 0 });
    expect(await move(repairs)).toEqual({ quotes: 0, repairs: 1 });
    expect(await move(null)).toEqual({ quotes: 0, repairs: 0 });
    expect((await ann.query(api.threads.getForCurrentUser, { threadId }))?.folderId).toBeNull();
  });

  test("a colleague's folder and a deleted one are refused", async () => {
    const { ann, cat, chat } = await setup();
    const threadId = await chat();
    const cats = await cat.mutation(api.folders.createFolder, { name: "Cat's jobs" });
    const deleted = await ann.mutation(api.folders.createFolder, { name: "Old" });
    await ann.mutation(api.folders.deleteFolder, { folderId: deleted });

    for (const folderId of [cats, deleted]) {
      await expect(ann.mutation(api.threads.setFolder, { threadId, folderId })).rejects.toThrow("Folder not found");
    }
  });

  test("a colleague can't file someone else's chat", async () => {
    const { cat, chat } = await setup();
    const threadId = await chat();
    const folderId = await cat.mutation(api.folders.createFolder, { name: "Cat's jobs" });

    await expect(cat.mutation(api.threads.setFolder, { threadId, folderId })).rejects.toThrow("Thread not found");
  });
});

describe("what a locked or incognito chat refuses", () => {
  test.each([
    ["sharing a locked chat", { lock: LOCK }, "shareThread", "You cannot share a locked chat."],
    ["branching a locked chat", { lock: LOCK }, "branchThread", "You cannot branch a locked chat."],
    ["branching an incognito chat", { incognito: true }, "branchThread", "Incognito chats can't be branched."],
  ] as const)("%s", async (_name, fields, action, message) => {
    const { ann, chat, say } = await setup();
    const threadId = await chat(fields);
    const messageId = await say(threadId, "user", "Why is the walk-in warm?");

    const call =
      action === "shareThread"
        ? ann.mutation(api.threads.shareThread, { threadId })
        : ann.mutation(api.threads.branchThread, { threadId, messageId });
    await expect(call).rejects.toThrow(message);
  });

  test("neither is sent to a model for a new name", async () => {
    const { t, ann, chat } = await setup();
    for (const fields of [{ lock: LOCK }, { incognito: true }]) {
      await ann.mutation(api.threads.regenerateTitle, { threadId: await chat(fields) });
    }
    expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
  });
});

test("clearing one incognito chat leaves one open in another tab, and never takes an ordinary chat", async () => {
  const { t, ann, chat } = await setup();
  const [closed, otherTab] = [await chat({ incognito: true }), await chat({ incognito: true })];
  const ordinary = await chat();

  const clear = (threadId: ChatId) => ann.mutation(api.threads.purgeIncognito, { threadId });
  expect(await clear(closed)).toEqual({ purged: 1 });
  // Another tab may have had it open too.
  expect(await clear(closed)).toEqual({ purged: 0 });
  expect(await clear(ordinary)).toEqual({ purged: 0 });

  const left = await t.run((ctx) => ctx.db.query("threads").collect());
  expect(left.map(({ _id }) => _id)).toEqual([otherTab, ordinary]);
});

describe("going back to an earlier message", () => {
  /** Two questions, each answered. Both replies have their text in the stream store. */
  async function twoAnswers({ t, chat, say }: World) {
    const threadId = await chat();
    const stream = () => t.run((ctx) => streams.createStream(ctx));
    const [firstStream, secondStream] = [await stream(), await stream()];
    await say(threadId, "user", "Why is the walk-in warm?");
    const first = await say(threadId, "assistant", "Check the fan.", { streamId: firstStream });
    const followUp = await say(threadId, "user", "It spins fine.");
    const second = await say(threadId, "assistant", "Then check the coil.", { streamId: secondStream });
    return { threadId, first, followUp, second, firstStream, secondStream };
  }

  test("removes what came after it, down to the text those replies and their files had saved", async () => {
    const world = await setup();
    const { t, ann, document, page } = world;
    const { threadId, first, second, firstStream, secondStream } = await twoAnswers(world);
    for (const createdByMessageId of [first, second]) {
      const text = await t.run((ctx) => ctx.db.insert("documentContents", { content: "Check the fan." }));
      const html = await t.run((ctx) => ctx.db.insert("htmlArtifactContents", { content: "<p>Fan</p>" }));
      await document(threadId, "Checklist", { createdByMessageId, contentId: text, content: undefined });
      await page(threadId, "Chart", { createdByMessageId, contentId: html, content: undefined });
    }

    expect(await ann.mutation(api.threads.rollbackToMessage, { threadId, messageId: first })).toEqual({ deleted: 2 });

    const left = await ann.query(api.messages.listForThread, { threadId });
    expect(left.map(({ content }) => content)).toEqual(["Why is the walk-in warm?", "Check the fan."]);
    for (const table of ["documents", "documentContents", "htmlArtifacts", "htmlArtifactContents"] as const) {
      expect(await t.run((ctx) => ctx.db.query(table).collect()), table).toHaveLength(1);
    }
    await expect(t.run((ctx) => streams.getStreamBody(ctx, secondStream))).rejects.toThrow("Stream not found");
    expect(await t.run((ctx) => streams.getStreamBody(ctx, firstStream))).toBeDefined();
  });

  /** Goes back to `to` in a chat summarized up to `covers`, then asks again. */
  async function askAfterGoingBack(covers: "first" | "second", to: "first" | "followUp") {
    const world = await setup();
    const { t, ann, say } = world;
    const { threadId, ...messages } = await twoAnswers(world);
    await t.run(async (ctx) => {
      await ctx.db.insert("threadCompaction", { threadId, summary: "The fan was fine." });
      await ctx.db.patch(threadId, {
        compactionBoundary: messages[covers],
        compactionStatus: "ready",
        compactionMarkers: [{ messageId: messages[covers], createdAt: 1 }],
      });
    });

    await ann.mutation(api.threads.rollbackToMessage, { threadId, messageId: messages[to] });
    const { compactionStatus, compactionMarkers } = (await ann.query(api.threads.getForCurrentUser, { threadId }))!;

    await say(threadId, "user", "What was it again?");
    await say(threadId, "assistant", "", { status: "streaming", streamId: "next" });
    const next = await t.query(internal.inference.getRequestForStream, { streamId: "next", userId: "ann" });
    return {
      compactionStatus,
      markers: compactionMarkers.length,
      summary: next.compactionSummary,
      firstSent: next.messages[0]?.content,
    };
  }

  test("drops the summary when what it covers goes, and the model reads the messages again", async () => {
    expect(await askAfterGoingBack("second", "first")).toEqual({
      compactionStatus: "idle",
      markers: 0,
      summary: undefined,
      firstSent: "Why is the walk-in warm?",
    });
  });

  test("keeps the summary when what it covers stays", async () => {
    expect(await askAfterGoingBack("first", "followUp")).toMatchObject({
      compactionStatus: "ready",
      markers: 1,
      summary: "The fan was fine.",
    });
  });

  test("to the last message changes nothing", async () => {
    const world = await setup();
    const { t, ann } = world;
    const { threadId, second } = await twoAnswers(world);
    const before = await t.run((ctx) => ctx.db.get(threadId));

    expect(await ann.mutation(api.threads.rollbackToMessage, { threadId, messageId: second })).toEqual({ deleted: 0 });
    expect(await t.run((ctx) => ctx.db.get(threadId))).toEqual(before);
  });

  test("a message from another chat is refused, for a branch too", async () => {
    const world = await setup();
    const { ann, chat } = world;
    const { first } = await twoAnswers(world);
    const elsewhere = { threadId: await chat(), messageId: first };

    await expect(ann.mutation(api.threads.rollbackToMessage, elsewhere)).rejects.toThrow("Message not found");
    await expect(ann.mutation(api.threads.branchThread, elsewhere)).rejects.toThrow("Message not found");
  });
});

describe("branching a chat", () => {
  test("keeps what was on screen up to that message: photos, tags, file names and settings", async () => {
    const { t, ann, chat, say, document } = await setup();
    const threadId = await chat();
    const tags = await t.run(async (ctx) => {
      const mine = { userId: "ann", enabled: true, ...NOW };
      const serverId = await ctx.db.insert("mcpServers", { ...mine, name: "Work Orders", url: "https://apps.test/mcp" });
      const skillId = await ctx.db.insert("skills", { ...mine, name: "Quotes", instructions: "Keep it short." });
      const installId = await ctx.db.insert("skillInstalls", { ...mine, skillId });
      return { integrations: [{ serverId, name: "Work Orders" }], skills: [{ installId, name: "Quotes" }] };
    });
    const script = { format: "code" as const, fileName: "timer.py", language: "python" };
    const timer = await document(threadId, "Timer", script);
    const photo = { id: "photo", name: "walk-in.jpg", size: 5, type: "image/jpeg" };
    const weather: Phase = { kind: "weather", place: "Fremont, CA", temp: 64 };
    const picks = { model: "Max", thinking: true, search: false };
    const stopped = { ...picks, status: "stopped" as const, outputTokens: 12, durationMs: 900 };
    await say(threadId, "user", "", { attachments: [photo] });
    await say(threadId, "assistant", "", { ...stopped, phases: [weather, documentCard(timer)] });
    const messageId = await say(threadId, "user", "Now quote it.", tags);
    await say(threadId, "assistant", "Here is the quote.");

    const branch = await ann.mutation(api.threads.branchThread, { threadId, messageId });

    const copied = await t.run(async (ctx) => {
      const inBranch = (row: { threadId: ChatId }) => row.threadId === branch.threadId;
      return {
        messages: (await ctx.db.query("messages").collect()).filter(inBranch),
        documents: (await ctx.db.query("documents").collect()).filter(inBranch),
      };
    });
    expect(copied.documents).toHaveLength(1);
    expect(copied.documents[0]).toMatchObject({ title: "Timer", ...script });
    expect(copied.messages).toHaveLength(3);
    expect(copied.messages).toMatchObject([
      { role: "user", content: "", attachments: [photo] },
      { role: "assistant", content: "", ...stopped, phases: [weather, documentCard(copied.documents[0]!._id)] },
      { role: "user", content: "Now quote it.", ...tags },
    ]);
  });

  test("leaves out a card still loading, and one whose file isn't ready or is from another chat", async () => {
    const { ann, chat, say, document, page } = await setup();
    const [threadId, otherChat] = [await chat(), await chat()];
    const messageId = await say(threadId, "assistant", "Here you go.", {
      phases: [
        { kind: "search", sources: 0, pending: true },
        pageCard(await page(threadId, "Half a chart", { status: "streaming" })),
        pageCard(await page(otherChat, "Chart from another chat")),
        documentCard(await document(otherChat, "Note from another chat")),
      ],
    });

    const branch = await ann.mutation(api.threads.branchThread, { threadId, messageId });

    const [copied] = await ann.query(api.messages.listForThread, { threadId: branch.threadId as ChatId });
    expect(copied).toMatchObject({ content: "Here you go.", status: "complete", phases: [] });
  });
});

describe("sharing a chat", () => {
  test("gives each finished file its own link, and sharing again covers newer ones", async () => {
    const { t, ann, chat, document, page } = await setup();
    const threadId = await chat();
    const links = () =>
      t.run(async (ctx) => {
        const files = [...(await ctx.db.query("documents").collect()), ...(await ctx.db.query("htmlArtifacts").collect())];
        return Object.fromEntries(files.map(({ title, shortId }) => [title, shortId ?? null]));
      });
    await document(threadId, "Checklist");
    await document(threadId, "Empty note", { content: "" });
    await page(threadId, "Chart");
    await page(threadId, "Half a chart", { status: "streaming" });
    await page(threadId, "Live jobs", { bindings: [{ id: "jobs", integration: "Work Orders", tool: "list_jobs" }] });

    const { shareId } = await ann.mutation(api.threads.shareThread, { threadId });
    const first = await links();
    expect(first).toEqual({
      Checklist: expect.any(String),
      "Empty note": null,
      Chart: expect.any(String),
      "Half a chart": null,
      "Live jobs": null,
    });

    await document(threadId, "Second checklist");
    expect(await ann.mutation(api.threads.shareThread, { threadId })).toEqual({ shareId });
    expect(await links()).toEqual({ ...first, "Second checklist": expect.any(String) });
  });

  test("a colleague who continues it gets a reply that is only a file, and can share it on", async () => {
    const { ann, cat, chat, say, document } = await setup();
    const threadId = await chat();
    await say(threadId, "user", "Write me a checklist.");
    await say(threadId, "assistant", "", { phases: [documentCard(await document(threadId, "Checklist"))] });
    const { shareId } = await ann.mutation(api.threads.shareThread, { threadId });

    const copy = await cat.mutation(api.threads.forkSharedThread, { shareId });
    const again = await cat.mutation(api.threads.shareThread, { threadId: copy.threadId as ChatId });

    const shared = await ann.query(api.threads.getSharedThread, { shareId: again.shareId });
    expect(shared?.messages.map(({ role, artifacts }) => [role, artifacts.length])).toEqual([
      ["user", 0],
      ["assistant", 1],
    ]);
    expect(Object.values(shared!.documents)).toMatchObject([{ title: "Checklist", content: "Check the fan." }]);
  });

  test("its page shows the pictures the chat made, never the person's own", async () => {
    const { t, ann, cat, chat, say } = await setup();
    const threadId = await chat();
    const store = (words: string) => t.run((ctx) => ctx.storage.store(new Blob([words], { type: "image/png" })));
    const [photo, drawing] = [await store("photo"), await store("drawing")];
    const file = (storageId: Id<"_storage">, name: string, type = "image/png") =>
      ({ id: name, name, size: 5, type, storageId });
    const painted = "https://files.test/painted.png";
    const failed: Phase = { kind: "image", ok: false, images: ["https://files.test/failed.png"] };
    await say(threadId, "user", "Draw the walk-in from this photo.", { attachments: [file(photo, "my-walk-in.png")] });
    await say(threadId, "assistant", "Here it is.", { phases: [{ kind: "image", ok: true, images: [painted] }, failed] });
    await say(threadId, "assistant", "", {
      attachments: [file(drawing, "walk-in.png"), file(photo, "notes.pdf", "application/pdf")],
    });
    await say(threadId, "assistant", "", { phases: [failed] });

    const { shareId } = await ann.mutation(api.threads.shareThread, { threadId });
    const shared = await cat.query(api.threads.getSharedThread, { shareId });

    const drawn = await t.run((ctx) => ctx.storage.getUrl(drawing));
    expect(shared?.messages.map(({ role, images }) => ({ role, images }))).toEqual([
      { role: "user", images: [] },
      { role: "assistant", images: [painted] },
      { role: "assistant", images: [drawn] },
    ]);
  });
});
