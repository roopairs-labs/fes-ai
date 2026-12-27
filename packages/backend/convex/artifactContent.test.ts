/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { createDocumentBody, createHtmlBody } from "./artifactContent";
import schema from "./schema";

/* The oldest documents and visuals keep their text on their own row. An edit
   moves it to a table of its own, and they stay in the chat's files. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };

type Body = {
  document: { content?: string; contentId?: Id<"documentContents"> };
  visual: { content?: string; contentId?: Id<"htmlArtifactContents"> };
};

/** A chat with one document and one visual, and its owner. */
async function chatWith(body: (ctx: MutationCtx) => Promise<Body>) {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const ids = await t.run(async (ctx) => {
    const { document, visual } = await body(ctx);
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler",
      createdAt: now,
      updatedAt: now,
    });
    const files = { threadId, userId: "ann", updatedAt: now };
    return {
      threadId,
      documentId: await ctx.db.insert("documents", { ...files, ...document, title: "Plan" }),
      htmlId: await ctx.db.insert("htmlArtifacts", {
        ...files,
        ...visual,
        title: "Dashboard",
        kind: "full",
        status: "complete",
      }),
    };
  });
  const ann = t.withIdentity(ANN);
  const listed = async () => {
    const { documents, visualizations } = await ann.query(api.threads.getThreadArtifacts, {
      threadId: ids.threadId,
      sandboxedPreview: true,
    });
    return [...documents, ...visualizations].map(({ title }) => title);
  };
  return { t, ann, ...ids, listed };
}

const onTheirOwnRow = async (): Promise<Body> => ({
  document: { content: "Check the gasket." },
  visual: { content: "<p>Check the gasket.</p>" },
});

test("a document edited by its owner stays in the chat's files", async () => {
  const { ann, documentId, listed } = await chatWith(onTheirOwnRow);
  expect(await listed()).toEqual(["Plan", "Dashboard"]);
  await ann.mutation(api.documents.updateDocumentContent, {
    documentId,
    content: "Check the gasket and the fan.",
  });
  expect(await listed()).toEqual(["Plan", "Dashboard"]);
  await ann.mutation(api.documents.updateDocumentContent, { documentId, content: " " });
  expect(await listed()).toEqual(["Dashboard"]);
});

test("a visual FES AI edits stays in the chat's files", async () => {
  const { t, htmlId, threadId, listed } = await chatWith(onTheirOwnRow);
  await t.mutation(internal.html.applyHtmlEdits, {
    htmlId,
    userId: "ann",
    threadId,
    edits: [{ find: "gasket", replace: "fan" }],
  });
  expect(await listed()).toEqual(["Plan", "Dashboard"]);
});

test("ones that already dropped out of the files are back", async () => {
  const { listed } = await chatWith(async (ctx) => ({
    document: { contentId: await createDocumentBody(ctx, "Check the gasket.") },
    visual: { contentId: await createHtmlBody(ctx, "<p>Check the gasket.</p>") },
  }));
  expect(await listed()).toEqual(["Plan", "Dashboard"]);
});
