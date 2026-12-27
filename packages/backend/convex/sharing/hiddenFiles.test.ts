/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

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

/** Gus sends only a photo, then a question with a file, and shares the chat. */
async function sharedChat(t: T) {
  const { threadId, storageId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Nameplate", createdAt: 1, updatedAt: 1 });
    const storageId = await ctx.storage.store(new Blob(["nameplate"]));
    const say = (at: number, message: Pick<Doc<"messages">, "role" | "content" | "attachments" | "status">) =>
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
    return { threadId, storageId };
  });
  const { shareId } = await t.withIdentity(as("gus")).mutation(api.threads.shareThread, { threadId });
  const details = [storageId, "att_1", "nameplate.jpg", "jpeg", "48213", "att_2", "invoice", "pdf", "7702", "Paid by"];
  return { shareId, details };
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
