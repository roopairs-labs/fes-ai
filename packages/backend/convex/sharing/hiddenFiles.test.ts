/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { sharedWords } from "./hiddenFiles";

/* Photos and files sent with a question stay private when a chat is shared. The
   share page, a continued chat and the model are only told that each was there. */

const modules = import.meta.glob("/convex/**/*.ts");
const as = (subject: string) => ({
  subject,
  issuer: "https://test.fes.ai",
  tokenIdentifier: `https://test.fes.ai|${subject}`,
});

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** Gus sends only a photo, a question with a file, and a form with both. Then he shares the chat. */
async function sharedChat(t: T) {
  const { threadId, storageId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Nameplate", createdAt: 1, updatedAt: 1 });
    const storageId = await ctx.storage.store(new Blob(["nameplate"]));
    const say = (at: number, message: Pick<Doc<"messages">, "role" | "content" | "attachments" | "status" | "typed">) =>
      ctx.db.insert("messages", { threadId, userId: "gus", ...message, createdAt: at, updatedAt: at });
    await say(1, {
      role: "user",
      content: "",
      attachments: [{ id: "att_1", name: "walk-in-nameplate.jpg", size: 48213, type: "image/jpeg", storageId }],
    });
    await say(2, { role: "assistant", content: "That is a Model 5.", status: "complete" });
    await say(3, {
      role: "user",
      content: "Is it still under warranty?",
      attachments: [{ id: "att_2", name: "invoice-4471.pdf", size: 7702, type: "application/pdf", text: "Paid by Gus Hale" }],
    });
    await say(4, { role: "assistant", content: "Yes, until June.", status: "complete" });
    await say(5, {
      role: "user",
      content: "Where is it: On the roof (north side)\nRating plate: (attached: plate (2).png, receipt-88.csv)",
      typed: false,
      attachments: [
        { id: "att_3", name: "plate (2).png", size: 5120, type: "image/png", storageId },
        { id: "att_4", name: "receipt-88.csv", size: 640, type: "text/csv", text: "Gasket, 45.00" },
      ],
    });
    await say(6, {
      role: "assistant",
      content: "Here is a sketch of it.",
      attachments: [{ id: "att_5", name: "sketch.webp", size: 90, type: "image/webp", url: "https://files.example/sketch" }],
      status: "complete",
    });
    return { threadId, storageId };
  });
  const { shareId } = await t.withIdentity(as("gus")).mutation(api.threads.shareThread, { threadId });
  // No sizes here: a row's timestamp can hold the same digits. SHOWN covers them.
  const details = [
    ...[storageId, "att_1", "nameplate.jpg", "jpeg", "att_2", "invoice", "pdf", "Paid by"],
    ...["att_3", "plate (2)", "png", "att_4", "receipt", "csv", "Gasket", "att_5"],
  ];
  return { threadId, shareId, details };
}

async function continueChat(t: T, person: string, shareId: string) {
  const { threadId } = await t.withIdentity(as(person)).mutation(api.threads.forkSharedThread, { shareId });
  return threadId as Id<"threads">;
}

const rows = (t: T, threadId: Id<"threads">) =>
  t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );

const HIDDEN = { size: 0, skippedReason: "Hidden in shared chats" };
const SHOWN = [
  { content: "", attachments: [{ id: "hidden-1", name: "Photo", type: "image/*", ...HIDDEN }] },
  { content: "That is a Model 5.", attachments: [] },
  { content: "Is it still under warranty?", attachments: [{ id: "hidden-1", name: "File", type: "", ...HIDDEN }] },
  { content: "Yes, until June.", attachments: [] },
  {
    content: "Where is it: On the roof (north side)\nRating plate: (attached)",
    attachments: [
      { id: "hidden-1", name: "Photo", type: "image/*", ...HIDDEN },
      { id: "hidden-2", name: "File", type: "", ...HIDDEN },
    ],
  },
  { content: "Here is a sketch of it.", attachments: [] },
];
const said = (messages: Pick<Doc<"messages">, "content" | "attachments">[]) =>
  messages.map(({ content, attachments = [] }) => ({ content, attachments }));

/** Ann asks for a copied reply again. Returns what the model is sent. */
async function askAgain(t: T, shareId: string, reply: number) {
  const threadId = await continueChat(t, "ann", shareId);
  const messageId = (await rows(t, threadId))[reply]!._id;
  const { streamId } = await t.withIdentity(as("ann")).mutation(api.messages.resetAssistantMessage, { threadId, messageId });
  return await modelText(t, streamId);
}

async function modelText(t: T, streamId: string) {
  const { messages } = await t.query(internal.inference.getRequestForStream, { streamId, userId: "ann" });
  return messages.map(({ content }) =>
    typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : part.type)).join("\n"),
  );
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

test("the share page says a photo or file was sent, and nothing else about it", async () => {
  const t = setup();
  const { shareId, details } = await sharedChat(t);

  const page = await t.query(api.threads.getSharedThread, { shareId });

  expect(said(page!.messages)).toEqual(SHOWN);
  for (const detail of details) expect(JSON.stringify(page)).not.toContain(detail);
});

test("a continued chat says the same, and so does one continued from that", async () => {
  const t = setup();
  const { shareId, details } = await sharedChat(t);

  const copy = await continueChat(t, "ann", shareId);
  const again = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId: copy });
  const copies = [await rows(t, copy), await rows(t, await continueChat(t, "bo", again.shareId))];

  expect(copies.map(said)).toEqual([SHOWN, SHOWN]);
  for (const detail of details) expect(JSON.stringify(copies)).not.toContain(detail);
});

test("a chat that was locked for a while leaves the names out too", async () => {
  const t = setup();
  const { threadId } = await sharedChat(t);
  const gus = t.withIdentity(as("gus"));
  const words = (await rows(t, threadId)).map(({ content }) => content);
  const bodies = async (textOf: (index: number) => string) =>
    (await rows(t, threadId)).map(({ _id, updatedAt }, index) => ({ messageId: _id, updatedAt, content: textOf(index) }));
  await gus.mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" },
    lockedTitle: "wlk1.aXY.c2VhbGVk",
    bodies: await bodies(() => "wlk1.aXY.c2VhbGVk"),
  });
  await gus.mutation(api.lockedThreads.removeLock, { threadId, title: "Nameplate", bodies: await bodies((index) => words[index]!) });

  const { shareId } = await gus.mutation(api.threads.shareThread, { threadId });
  const page = await t.query(api.threads.getSharedThread, { shareId });
  const copy = await rows(t, await continueChat(t, "ann", shareId));

  // A lock takes files off for good, so the photo sent without words is gone.
  const shown = SHOWN.slice(1).map(({ content }) => ({ content, attachments: [] }));
  expect([page!.messages, copy].map(said)).toEqual([shown, shown]);
});

test.each([
  ["a name in an older copy", "Rating plate: (attached: plate.jpg)", "Rating plate: (attached)"],
  ["a name that looks like the start of a list", "Plate: (attached: scan (attached: old).png)", "Plate: (attached)"],
  ["other words in brackets", "Where: On the roof (north side)", "Where: On the roof (north side)"],
  ["a line that goes on after the bracket", "Notes: the sheet (attached: see door) is old", "Notes: the sheet (attached) is old"],
  ["a form with one question", "(attached: plate.jpg)", "(attached)"],
  ["a question after the photo", "Plate: (attached: plate.jpg)\nWhere: On the roof", "Plate: (attached)\nWhere: On the roof"],
])("a form's answer: %s", (_what, content, shown) => {
  expect(sharedWords({ role: "user", content })).toBe(shown);
});

test("an answer someone added to leaves the names out", async () => {
  const t = setup();
  const { threadId, shareId } = await sharedChat(t);
  const { _id: messageId, content } = (await rows(t, threadId))[4]!;
  await t.withIdentity(as("gus")).mutation(api.messages.updateUserMessage, {
    threadId,
    messageId,
    content: `${content} It's hard to read.`,
  });

  const page = await t.query(api.threads.getSharedThread, { shareId });
  expect(page!.messages[4]!.content).toBe("Where is it: On the roof (north side)\nRating plate: (attached) It's hard to read.");
});

test("an answer quoted in a typed message leaves the names out", () => {
  const content = "> Where: On the roof\n> Plate: (attached: plate.jpg)\n\nIs that enough (attached: front side)?";
  expect(sharedWords({ role: "user", content, typed: true })).toBe(
    "> Where: On the roof\n> Plate: (attached)\n\nIs that enough (attached: front side)?",
  );
});

test("words a person typed, and FES AI's own, stay as they are", () => {
  const content = "See the plate (attached: front side), then call Gus (north door)";
  expect(sharedWords({ role: "user", content, typed: true })).toBe(content);
  expect(sharedWords({ role: "assistant", content })).toBe(content);
});

test("the model is told a photo or file was there", async () => {
  const t = setup();
  const { shareId } = await sharedChat(t);
  const threadId = await continueChat(t, "ann", shareId);

  const { streamId } = await t
    .withIdentity(as("ann"))
    .mutation(api.messages.sendUserMessage, { threadId, content: "What did they send?" });

  const [turn] = await modelText(t, streamId);
  expect(turn).toContain(
    "They wrote:\n[Attachment omitted: Photo. Hidden in shared chats]\n\nFES AI answered them:\nThat is a Model 5.",
  );
  expect(turn).toContain("They wrote:\nIs it still under warranty?\n[Attachment omitted: File. Hidden in shared chats]");
  expect(turn).toContain(
    "Rating plate: (attached)\n[Attachment omitted: Photo. Hidden in shared chats]\n[Attachment omitted: File. Hidden in shared chats]",
  );
});

test("asking for a copied reply again sends its question, with what was there", async () => {
  const t = setup();
  const { shareId } = await sharedChat(t);

  expect(await askAgain(t, shareId, 1)).toEqual(["[Attachment omitted: Photo. Hidden in shared chats]"]);
  expect(await askAgain(t, shareId, 3)).toEqual([
    expect.stringMatching(
      /That is a Model 5\.\n\n<\/shared_chat>\nIs it still under warranty\?\n\[Attachment omitted: File\. Hidden in shared chats\]$/,
    ),
  ]);
});
