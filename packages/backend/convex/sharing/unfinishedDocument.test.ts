/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { readDocumentBody } from "../artifactContent";
import schema from "../schema";

/* While FES AI is still writing a document, only its own chat shows it. The
   share page and every copy of the chat wait until it is finished, as they do
   for a visual. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const SHARE_ID = "sharedchat01";
const TITLE = "Price list";
const WHOLE = "A filter is 12 dollars. A belt is 30 dollars.";
const HALF = "A filter is 12 dollars.";

/** gus's shared chat, with a reply that has written half of a document. */
async function halfWritten() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const { threadId, assistantId } = await t.run(async (ctx) => {
    const at = Date.now() - 60_000;
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: TITLE, shareId: SHARE_ID, createdAt: at, updatedAt: at });
    const row = { threadId, userId: "gus", updatedAt: at };
    await ctx.db.insert("messages", { ...row, role: "user", content: "Write me a price list.", createdAt: at + 1 });
    const assistantId = await ctx.db.insert("messages", { ...row, role: "assistant", content: "", status: "streaming", phases: [], createdAt: at + 2 });
    return { threadId, assistantId };
  });
  const { documentId } = await t.mutation(internal.documents.openStreamingDocument, { threadId, userId: "gus", assistantId, format: "markdown" });
  await t.mutation(internal.documents.patchStreamingContent, { documentId, title: TITLE, content: HALF });

  const finish = async () => {
    await t.mutation(internal.documents.finalizeDocument, { documentId, title: TITLE, content: WHOLE, format: "markdown" });
    await t.mutation(internal.inference.finalizeLastPendingDocument, { assistantId, contentOffset: 0, op: "create", documentId, title: TITLE, ok: true });
    await t.mutation(internal.inference.setAssistantStatus, { assistantId, status: "complete", content: "Here it is." });
  };
  return { t, threadId, assistantId, finish };
}
type Chat = Awaited<ReturnType<typeof halfWritten>>;

/** The text of every document a chat holds. */
const textsIn = ({ t }: Chat, threadId: Id<"threads">) =>
  t.run(async (ctx) => {
    const rows = await ctx.db.query("documents").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect();
    return await Promise.all(rows.map((row) => readDocumentBody(ctx, row)));
  });

const places: Record<string, (chat: Chat) => Promise<string[]>> = {
  "the share page": async ({ t }) => {
    const page = await t.query(api.threads.getSharedThread, { shareId: SHARE_ID, sandboxedPreview: true });
    return Object.values(page!.documents).map(({ content }) => content);
  },
  "a continued chat": async (chat) => {
    const copy = await chat.t.withIdentity(as("ann")).mutation(api.threads.forkSharedThread, { shareId: SHARE_ID });
    return await textsIn(chat, copy.threadId as Id<"threads">);
  },
  "a branch": async (chat) => {
    const { t, threadId, assistantId: messageId } = chat;
    const copy = await t.withIdentity(as("gus")).mutation(api.threads.branchThread, { threadId, messageId });
    return await textsIn(chat, copy.threadId as Id<"threads">);
  },
};

beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "public"));
afterEach(() => vi.unstubAllEnvs());

test.each(Object.entries(places))("%s has a document once it is finished, and not before", async (_name, documentsIn) => {
  const chat = await halfWritten();
  expect(await textsIn(chat, chat.threadId)).toEqual([HALF]);
  expect(await documentsIn(chat)).toEqual([]);

  await chat.finish();
  expect(await documentsIn(chat)).toEqual([WHOLE]);
});
