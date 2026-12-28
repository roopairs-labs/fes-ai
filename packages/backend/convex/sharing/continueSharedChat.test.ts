/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { createDocumentBody, createHtmlBody } from "../artifactContent";
import schema from "../schema";

/* "Continue this chat" copies a shared chat into the reader's own account.
   The copy holds the documents and visuals the share page shows, and no
   others: each one has a card on the page and a card in the copy, and opens
   the same way in both. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});
const SHARE_ID = "sharedchat01";

type Phase = NonNullable<Doc<"messages">["phases"]>[number];

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** Fill in a chat that gus shares: `write` adds its messages, in order. */
async function sharedChat(
  t: T,
  write: (chat: {
    say: (role: "user" | "assistant", content: string, rest?: Partial<Doc<"messages">>) => Promise<void>;
    document: (title: string, rest?: Partial<Doc<"documents">>) => Promise<Phase>;
    visual: (title: string, rest?: Partial<Doc<"htmlArtifacts">>) => Promise<Phase>;
  }) => Promise<void>,
) {
  return await t.run(async (ctx) => {
    // In the past, so a message sent after continuing sorts last.
    const now = Date.now() - 60_000;
    for (const [name, userId] of [["Acme HVAC", "ann"], ["Beta Refrigeration", "gus"]] as const) {
      const workspaceId = await ctx.db.insert("workspaces", { name, ownerUserId: userId, createdAt: now, kind: "company" });
      await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.test`,
        role: "owner",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    const threadId = await ctx.db.insert("threads", {
      userId: "gus",
      title: "Walk-in cooler",
      shareId: SHARE_ID,
      createdAt: now,
      updatedAt: now,
    });
    let at = now;
    await write({
      say: async (role, content, rest = {}) => {
        at += 1;
        await ctx.db.insert("messages", {
          threadId,
          userId: "gus",
          role,
          content,
          createdAt: at,
          updatedAt: at,
          ...(role === "assistant" ? { status: "complete" as const } : {}),
          ...rest,
        });
      },
      document: async (title, rest = {}) => ({
        kind: "document",
        op: "create",
        ok: true,
        title,
        documentId: await ctx.db.insert("documents", {
          threadId,
          userId: "gus",
          title,
          contentId: await createDocumentBody(ctx as MutationCtx, `Text of ${title}`),
          hasContent: true,
          format: "markdown",
          status: "complete",
          updatedAt: now,
          ...rest,
        }),
      }),
      visual: async (title, rest = {}) => ({
        kind: "html",
        op: "create",
        ok: true,
        title,
        mode: "full",
        htmlId: await ctx.db.insert("htmlArtifacts", {
          threadId,
          userId: "gus",
          kind: "full",
          title,
          contentId: await createHtmlBody(ctx as MutationCtx, `<p>${title}</p>`),
          hasContent: true,
          status: "complete",
          updatedAt: now,
          ...rest,
        }),
      }),
    });
    return threadId;
  });
}

const LIVE_DATA = { runtime: "react" as const, bindings: [{ id: "jobs", integration: "Field Mail", tool: "list_jobs" }] };

/** A chat with something of every kind, shown on the page or not. */
const mixedChat = (t: T) =>
  sharedChat(t, async ({ say, document, visual }) => {
    const plan = await document("Plan");
    await say("user", "What does this cooler need?", {
      attachments: [{ id: "photo", name: "cooler.jpg", size: 1, type: "image/jpeg" }],
    });
    await say("assistant", "Here is the plan.", {
      phases: [{ kind: "thought", durationMs: 5, text: "Thinking" }, { ...plan, contentOffset: 4 } as Phase],
    });
    const script = await document("Timer", { format: "code", fileName: "timer.py", language: "python" });
    await say("assistant", "Here is the script.", { phases: [script] });
    await say("assistant", "Here is the page.", { phases: [await visual("Page", { shortId: "pagelink0001" })] });
    await say("assistant", "And one made after the link.", { phases: [await visual("Late page")] });
    await say("assistant", "A small app too.", { phases: [await visual("App", { kind: "inline", runtime: "react" })] });
    const renamed = await visual("Current name", { kind: "inline" });
    await say("assistant", "One more page.", { phases: [{ ...renamed, title: "Working name" } as Phase] });
    const retitled = await document("Current plan");
    await say("assistant", "One more plan.", { phases: [{ ...retitled, title: "Working plan" } as Phase] });
    await say("assistant", "I changed the plan.", { phases: [{ ...plan, op: "edit", editCount: 2 } as Phase] });
    await say("assistant", "Your jobs at a glance.", { phases: [await visual("Held back", LIVE_DATA)] });
    await say("assistant", "", { phases: [await visual("Held back alone", LIVE_DATA)] });
    await say("assistant", "This page is not done.", { phases: [await visual("Half a page", { status: "streaming" })] });
    await say("assistant", "Something went wrong.", { status: "error", phases: [await document("Failed draft")] });
    await say("assistant", "That did not work.", { phases: [{ ...(await document("Dropped")), ok: false } as Phase] });
    await document("No card");
    await visual("No card page");
  });

type Card = Record<string, unknown>;

/** The share page, message by message, with what each card opens. The locked
 *  cards of held-back visuals are left out. */
async function sharePage(t: T) {
  const page = (await t
    .withIdentity(as("ann"))
    .query(api.threads.getSharedThread, { shareId: SHARE_ID, sandboxedPreview: true }))!;
  return page.messages.map(({ role, content, createdAt, artifacts, attachments }) => ({
    role,
    content,
    createdAt,
    ...(attachments.length > 0 ? { attachments } : {}),
    cards: artifacts.flatMap(({ refId, index: _place, ...card }): Card[] => {
      if (card.kind === "document") {
        const { shortId: _link, ...file } = page.documents[refId]!;
        return [{ ...card, ...file }];
      }
      const { shortId: _link, dataLocked, kind: mode, ...file } = page.visualizations[refId]!;
      return dataLocked ? [] : [{ ...card, ...file, mode }];
    }),
  }));
}

async function continueChat(t: T) {
  const { threadId } = await t
    .withIdentity(as("ann"))
    .mutation(api.threads.forkSharedThread, { shareId: SHARE_ID });
  return threadId as Id<"threads">;
}

/** The copy, message by message, with what each card opens in its new owner's
 *  app. A card is null when its file is not theirs, not in this chat, or not
 *  the size the card says. */
async function continuedChat(t: T, threadId: Id<"threads">) {
  const asAnn = t.withIdentity(as("ann"));
  const messages = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );
  const open = async (phase: Phase): Promise<Card | null> => {
    if (phase.kind !== "document" && phase.kind !== "html") throw new Error(`Unexpected ${phase.kind} card`);
    const { kind, op, title, editCount = null, contentOffset = null } = phase;
    const card = { kind, op, title, editCount, contentOffset };
    if (phase.kind === "document") {
      const file = await asAnn.query(api.documents.getDocument, { documentId: phase.documentId! });
      if (file?.threadId !== threadId) return null;
      const { content, format, fileName = null, language = null } = file;
      return { ...card, content, format, fileName, language };
    }
    const file = await asAnn.query(api.html.getHtmlArtifact, { htmlId: phase.htmlId!, sandboxedPreview: true });
    if (file?.threadId !== threadId || file.kind !== phase.mode) return null;
    const { content, runtime = "html", kind: mode } = file;
    return { ...card, content, runtime, mode };
  };
  return await Promise.all(
    messages.map(async ({ role, content, createdAt, attachments, phases = [] }) => ({
      role,
      content,
      createdAt,
      ...(attachments ? { attachments } : {}),
      cards: await Promise.all(phases.map(open)),
    })),
  );
}

/** Every document and visual a chat holds, whether or not a card shows it. */
async function filesIn(t: T, threadId: Id<"threads">) {
  return await t.run(async (ctx) => {
    const documents = await ctx.db
      .query("documents")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .collect();
    const visuals = await ctx.db
      .query("htmlArtifacts")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .collect();
    return [...documents, ...visuals];
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe.each(["invite_only", "public"])("continuing a shared chat, %s mode", (mode) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    vi.stubEnv("FES_ACCESS_MODE", mode);
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  });

  test("copies the documents and visuals the page shows, and no others", async () => {
    const t = setup();
    await mixedChat(t);

    const files = await filesIn(t, await continueChat(t));

    expect(files.map(({ title }) => title).sort()).toEqual([
      "App",
      "Current name",
      "Current plan",
      "Late page",
      "Page",
      "Plan",
      "Timer",
    ]);
  });

  test("keeps every message the page shows, with the same cards", async () => {
    const t = setup();
    await mixedChat(t);
    const page = await sharePage(t);

    const copy = await continuedChat(t, await continueChat(t));

    // A held-back visual leaves its message's words. A message that was only
    // that visual has nothing left to show.
    expect(copy).toEqual(page.filter(({ content, cards }) => content || cards.length > 0));
    expect(copy.map(({ content }) => content)).toEqual([
      "What does this cooler need?",
      "Here is the plan.",
      "Here is the script.",
      "Here is the page.",
      "And one made after the link.",
      "A small app too.",
      "One more page.",
      "One more plan.",
      "I changed the plan.",
      "Your jobs at a glance.",
      "This page is not done.",
      "That did not work.",
    ]);
  });

  test("starts on the default model, whichever one the shared chat used", async () => {
    const t = setup();
    const source = await mixedChat(t);
    await t.run((ctx) => ctx.db.patch(source, { model: "Pro" }));

    const threadId = await continueChat(t);

    expect((await t.run((ctx) => ctx.db.get(threadId)))?.model).toBe("Auto");
  });

  test("the copy takes a new message, and the model gets only what was copied", async () => {
    const t = setup();
    await mixedChat(t);
    const threadId = await continueChat(t);

    const { streamId } = await t
      .withIdentity(as("ann"))
      .mutation(api.messages.sendUserMessage, { threadId, content: "What should I do first?" });
    const turn = await t.query(internal.inference.getRequestForStream, { streamId, userId: "ann" });

    expect(turn.messages.at(-1)?.role).toBe("user");
    expect(JSON.stringify(turn.messages.at(-1))).toContain("What should I do first?");
    expect(turn.threadDocuments.map(({ title }) => title).sort()).toEqual(["Current plan", "Plan", "Timer"]);
    expect(turn.threadHtmlArtifacts.map(({ title }) => title).sort()).toEqual(["App", "Current name", "Late page", "Page"]);
    for (const title of ["Held back", "Half a page", "Failed draft", "Dropped", "No card", "Working name", "Working plan"]) {
      expect(JSON.stringify(turn)).not.toContain(title);
    }
  });

  test("leaves the shared chat as it was", async () => {
    const t = setup();
    const source = await mixedChat(t);
    const before = [await sharePage(t), await filesIn(t, source)];

    await continueChat(t);

    expect([await sharePage(t), await filesIn(t, source)]).toEqual(before);
  });
});

describe("what the share page is sent", () => {
  const page = async (t: T) =>
    (await t
      .withIdentity(as("ann"))
      .query(api.threads.getSharedThread, { shareId: SHARE_ID, sandboxedPreview: true }))!;
  const files = ({ documents, visualizations }: Awaited<ReturnType<typeof page>>) =>
    Object.keys({ ...documents, ...visualizations }).sort();

  test("the files its messages have a card for, and no others", async () => {
    const t = setup();
    await mixedChat(t);

    const sent = await page(t);

    const cards = sent.messages.flatMap(({ artifacts }) => artifacts.map(({ refId }) => refId as string));
    expect(cards.length).toBeGreaterThan(0);
    expect(files(sent)).toEqual([...new Set(cards)].sort());
  });

  test("nothing from a reply that is being made again", async () => {
    const t = setup();
    const threadId = await sharedChat(t, async ({ say, document, visual }) => {
      await say("user", "What does this cooler need?");
      await say("assistant", "Here is the plan.", { phases: [await document("Plan"), await visual("Page")] });
    });
    expect(files(await page(t))).toHaveLength(2);

    const reply = await t.run((ctx) =>
      ctx.db.query("messages").withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "assistant")).unique(),
    );
    await t.withIdentity(as("gus")).mutation(api.messages.resetAssistantMessage, { threadId, messageId: reply!._id });

    expect(files(await page(t))).toEqual([]);
  });

  test("a file whose only card left is an update to it", async () => {
    const t = setup();
    await sharedChat(t, async ({ say, document, visual }) => {
      const [plan, guide] = [await document("Plan"), await visual("Guide")];
      await say("assistant", "", { status: "streaming", phases: [] });
      await say("assistant", "I changed both.", {
        phases: [plan, guide].map((card) => ({ ...card, op: "edit", editCount: 1 }) as Phase),
      });
    });

    expect(files(await page(t))).toHaveLength(2);
  });
});
