/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  createDocumentBody,
  createHtmlBody,
  readDocumentBody,
  readHtmlBody,
} from "../artifactContent";
import schema from "../schema";

/* An AI edit can change the documents and visuals of the chat it runs in, and
   no others. The chat comes from the running turn, never from the model.
   artifactEditTurn.test.ts drives the same rule through a whole reply. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

type Artifacts = { documentId: Id<"documents">; htmlId: Id<"htmlArtifacts"> };
type Chat = Artifacts & { threadId: Id<"threads"> };
type Edits = { find: string; replace: string }[];

async function addChat(
  t: T,
  text: string,
  { userId = "ann", incognito = false } = {},
): Promise<Chat> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId,
      title: "Walk-in cooler",
      createdAt: now,
      updatedAt: now,
      ...(incognito ? { incognito } : {}),
    });
    const documentId = await ctx.db.insert("documents", {
      threadId,
      userId,
      title: "Plan",
      contentId: await createDocumentBody(ctx, text),
      hasContent: true,
      status: "complete",
      updatedAt: now,
    });
    const htmlId = await ctx.db.insert("htmlArtifacts", {
      threadId,
      userId,
      kind: "full",
      title: "Dashboard",
      contentId: await createHtmlBody(ctx, text),
      hasContent: true,
      status: "complete",
      updatedAt: now,
    });
    return { threadId, documentId, htmlId };
  });
}

/** Branch a chat at a reply that made both of its artifacts. */
async function branch(t: T, chat: Chat): Promise<Chat> {
  const messageId = await t.run((ctx) =>
    ctx.db.insert("messages", {
      threadId: chat.threadId,
      userId: "ann",
      role: "assistant",
      content: "Here you go.",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: "complete",
      phases: [
        { kind: "document", op: "create", documentId: chat.documentId, ok: true },
        { kind: "html", op: "create", mode: "full", htmlId: chat.htmlId, ok: true },
      ],
    }),
  );
  const { threadId } = (await t
    .withIdentity(ANN)
    .mutation(api.threads.branchThread, { threadId: chat.threadId, messageId })) as {
    threadId: Id<"threads">;
  };
  return await t.run(async (ctx) => {
    const document = await ctx.db
      .query("documents")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .unique();
    const html = await ctx.db
      .query("htmlArtifacts")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .unique();
    return { threadId, documentId: document!._id, htmlId: html!._id };
  });
}

const KINDS = [
  {
    kind: "document",
    edit: (t: T, target: Artifacts, threadId: Id<"threads"> | undefined, edits: Edits) =>
      t.mutation(internal.documents.applyDocumentEdits, {
        documentId: target.documentId,
        userId: "ann",
        threadId,
        edits,
      }),
    read: (t: T, target: Artifacts) =>
      t.run(async (ctx) => readDocumentBody(ctx, (await ctx.db.get(target.documentId))!)),
  },
  {
    kind: "visual",
    edit: (t: T, target: Artifacts, threadId: Id<"threads"> | undefined, edits: Edits) =>
      t.mutation(internal.html.applyHtmlEdits, {
        htmlId: target.htmlId,
        userId: "ann",
        threadId,
        edits,
      }),
    read: (t: T, target: Artifacts) =>
      t.run(async (ctx) => readHtmlBody(ctx, (await ctx.db.get(target.htmlId))!)),
  },
];

const BEFORE = "Check the door seal.";
const AFTER = "Check the door gasket.";
const SWAP = [{ find: "door seal", replace: "door gasket" }];

const LANDED = { ok: true, applied: 1, failed: [] };
/** Refused, with nothing about the artifact in the answer. */
const REFUSED = {
  ok: false,
  applied: 0,
  failed: [{ find: "", reason: expect.stringContaining("not found in this chat") }],
  title: "",
  content: "",
};

describe.each(KINDS)("$kind edits", ({ edit, read }) => {
  test("land in the artifact's own chat", async () => {
    const t = setup();
    const here = await addChat(t, BEFORE);

    expect(await edit(t, here, here.threadId, SWAP)).toMatchObject(LANDED);
    expect(await read(t, here)).toBe(AFTER);
  });

  test.each([{ incognito: false }, { incognito: true }])(
    "are refused from another chat of the same person (incognito: $incognito)",
    async ({ incognito }) => {
      const t = setup();
      const here = await addChat(t, "Something else.");
      const there = await addChat(t, BEFORE, { incognito });

      expect(await edit(t, there, here.threadId, SWAP)).toMatchObject(REFUSED);
      expect(
        await edit(t, there, here.threadId, [{ find: "no such words", replace: "" }]),
      ).toMatchObject(REFUSED);
      expect(await read(t, there)).toBe(BEFORE);
    },
  );

  test("are refused when the call names no chat", async () => {
    const t = setup();
    const here = await addChat(t, BEFORE);

    expect(await edit(t, here, undefined, SWAP)).toMatchObject(REFUSED);
    expect(await read(t, here)).toBe(BEFORE);
  });

  test("are refused on someone else's artifact, whichever chat is named", async () => {
    const t = setup();
    const here = await addChat(t, "Something else.");
    const bobs = await addChat(t, BEFORE, { userId: "bob" });

    expect(await edit(t, bobs, bobs.threadId, SWAP)).toMatchObject(REFUSED);
    expect(await edit(t, bobs, here.threadId, SWAP)).toMatchObject(REFUSED);
    expect(await read(t, bobs)).toBe(BEFORE);
  });

  test("in a branched chat reach the branch's copy, never the original", async () => {
    const t = setup();
    const original = await addChat(t, BEFORE);
    const copy = await branch(t, original);

    expect(await edit(t, original, copy.threadId, SWAP)).toMatchObject(REFUSED);
    expect(await edit(t, copy, copy.threadId, SWAP)).toMatchObject(LANDED);
    expect(await read(t, copy)).toBe(AFTER);
    expect(await read(t, original)).toBe(BEFORE);
  });
});
