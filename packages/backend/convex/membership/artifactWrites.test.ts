/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { readDocumentBody, readHtmlBody } from "../artifactContent";
import schema from "../schema";

/* The streamed artifact writes (documents, HTML and React pages, data
   bindings) run outside any tool call, straight off the model stream. Each
   write mutation re-reads the seat in its own transaction, so a member
   removed mid-turn can't get another artifact row or body written. */

const modules = import.meta.glob("/convex/**/*.ts");

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? `UNCODED: ${(error as Error).message}`;
  }
  return undefined;
}

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Cooler",
      createdAt: now,
      updatedAt: now,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      status: "streaming",
      phases: [],
    });
    return { seat, threadId, assistantId };
  });
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
});
afterEach(() => vi.unstubAllEnvs());

describe("documents", () => {
  test("a removed member can't open, stream into, finalize or edit a document", async () => {
    const t = setup();
    const { seat, threadId, assistantId } = await seed(t);
    const { documentId } = await t.mutation(internal.documents.openStreamingDocument, {
      threadId,
      userId: "bob",
      assistantId,
      format: "markdown",
    });
    await t.mutation(internal.documents.patchStreamingContent, {
      documentId,
      title: "Plan",
      content: "Step one",
    });
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));

    expect(
      await code(
        t.mutation(internal.documents.openStreamingDocument, {
          threadId,
          userId: "bob",
          assistantId,
          format: "markdown",
        }),
      ),
    ).toBe("NOT_A_MEMBER");
    await t.mutation(internal.documents.patchStreamingContent, {
      documentId,
      title: "Plan",
      content: "Step one, step two",
    });
    await t.mutation(internal.documents.finalizeDocument, {
      documentId,
      title: "Final plan",
      content: "Everything",
      format: "markdown",
    });
    const edit = await t.mutation(internal.documents.applyDocumentEdits, {
      documentId,
      userId: "bob",
      threadId,
      edits: [{ find: "Step one", replace: "Nothing" }],
    });
    expect(edit.applied).toBe(0);

    const docs = await t.run((ctx) => ctx.db.query("documents").collect());
    expect(docs).toHaveLength(1);
    // The partial body from before the removal stays; nothing after it lands.
    expect(docs[0]!.title).toBe("Plan");
    expect(await t.run((ctx) => readDocumentBody(ctx, docs[0]!))).toBe("Step one");
    // The row no longer reads as streaming.
    expect(docs[0]!.status).toBe("complete");
  });

  test("still a member: the same writes go through", async () => {
    const t = setup();
    const { threadId, assistantId } = await seed(t);
    const { documentId } = await t.mutation(internal.documents.openStreamingDocument, {
      threadId,
      userId: "bob",
      assistantId,
      format: "markdown",
    });
    await t.mutation(internal.documents.finalizeDocument, {
      documentId,
      title: "Final plan",
      content: "Everything",
      format: "markdown",
    });
    const edit = await t.mutation(internal.documents.applyDocumentEdits, {
      documentId,
      userId: "bob",
      threadId,
      edits: [{ find: "Everything", replace: "All of it" }],
    });
    expect(edit.applied).toBe(1);
    const doc = await t.run((ctx) => ctx.db.get(documentId));
    expect(doc).toMatchObject({ title: "Final plan", status: "complete" });
  });
});

describe("HTML and React artifacts", () => {
  test("a removed member can't create, stream into, finalize, edit or seed an artifact", async () => {
    const t = setup();
    const { seat, threadId } = await seed(t);
    const { htmlId } = await t.mutation(internal.html.createStreamingHtml, {
      threadId,
      userId: "bob",
      kind: "full",
      runtime: "react",
    });
    await t.mutation(internal.html.patchHtmlContent, { htmlId, content: "<div>partial" });
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));

    expect(
      await code(
        t.mutation(internal.html.createStreamingHtml, { threadId, userId: "bob", kind: "inline" }),
      ),
    ).toBe("NOT_A_MEMBER");
    await t.mutation(internal.html.patchHtmlContent, { htmlId, content: "<div>partial, more" });
    await t.mutation(internal.html.finalizeStreamingHtml, {
      htmlId,
      title: "Dashboard",
      content: "<div>done</div>",
    });
    const edit = await t.mutation(internal.html.applyHtmlEdits, {
      htmlId,
      userId: "bob",
      threadId,
      edits: [{ find: "partial", replace: "x" }],
    });
    expect(edit.applied).toBe(0);

    const rows = await t.run((ctx) => ctx.db.query("htmlArtifacts").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.title).toBe("");
    expect(await t.run((ctx) => readHtmlBody(ctx, rows[0]!))).toBe("<div>partial");
    expect(await t.run((ctx) => ctx.db.query("artifactBindingCache").collect())).toEqual([]);
  });

  test("still a member: the same edit goes through", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    const { htmlId } = await t.mutation(internal.html.createStreamingHtml, {
      threadId,
      userId: "bob",
      kind: "full",
      runtime: "react",
    });
    await t.mutation(internal.html.patchHtmlContent, { htmlId, content: "<div>partial" });
    const edit = await t.mutation(internal.html.applyHtmlEdits, {
      htmlId,
      userId: "bob",
      threadId,
      edits: [{ find: "partial", replace: "x" }],
    });
    expect(edit.applied).toBe(1);
  });

  async function streamingInlineReact(t: T) {
    const seeded = await seed(t);
    const { htmlId } = await t.mutation(internal.html.createStreamingHtml, {
      threadId: seeded.threadId,
      userId: "bob",
      kind: "inline",
      runtime: "react",
    });
    await t.run((ctx) =>
      ctx.db.patch(seeded.assistantId, {
        phases: [{ kind: "html", op: "create", mode: "inline", pending: true, htmlId, contentOffset: 0 }],
      }),
    );
    return { ...seeded, htmlId };
  }

  test("a removed member's streaming React artifact is not promoted to the side panel", async () => {
    const t = setup();
    const { seat, assistantId, htmlId } = await streamingInlineReact(t);
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));
    await t.mutation(internal.inference.promoteStreamingArtifactToFull, { assistantId, htmlId });
    expect((await t.run((ctx) => ctx.db.get(htmlId)))?.kind).toBe("inline");
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.[0]).toMatchObject({ mode: "inline" });
  });

  test("still a member: promotion moves the row and its card together", async () => {
    const t = setup();
    const { assistantId, htmlId } = await streamingInlineReact(t);
    await t.mutation(internal.inference.promoteStreamingArtifactToFull, { assistantId, htmlId });
    expect((await t.run((ctx) => ctx.db.get(htmlId)))?.kind).toBe("full");
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.[0]).toMatchObject({ mode: "full" });
  });

  test("still a member: finalize writes the body", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    const { htmlId } = await t.mutation(internal.html.createStreamingHtml, {
      threadId,
      userId: "bob",
      kind: "full",
    });
    await t.mutation(internal.html.finalizeStreamingHtml, {
      htmlId,
      title: "Dashboard",
      content: "<div>done</div>",
    });
    const row = await t.run((ctx) => ctx.db.get(htmlId));
    expect(row).toMatchObject({ title: "Dashboard", status: "complete" });
  });
});
