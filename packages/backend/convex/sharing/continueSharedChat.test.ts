/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  createDocumentBody,
  createHtmlBody,
  readDocumentBody,
  readHtmlBody,
} from "../artifactContent";
import schema from "../schema";

/* "Continue this chat" copies a shared chat into the reader's own account.
   The copy holds the documents and visuals the share page shows, and no
   others: each one has a card on the page and a card in the copy. */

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
    document: (title: string) => Promise<Phase>;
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
      document: async (title) => ({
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
    await say("user", "What does this cooler need?");
    await say("assistant", "Here is the plan.", { phases: [plan] });
    await say("assistant", "Here is the page.", { phases: [await visual("Page", { shortId: "pagelink0001" })] });
    await say("assistant", "And one made after the link.", { phases: [await visual("Late page")] });
    await say("assistant", "A small app too.", { phases: [await visual("App", { runtime: "react" })] });
    const renamed = await visual("Current name");
    await say("assistant", "One more page.", { phases: [{ ...renamed, title: "Working name", mode: "inline" } as Phase] });
    await say("assistant", "I changed the plan.", { phases: [{ ...plan, op: "edit", editCount: 1 } as Phase] });
    await say("assistant", "Your jobs at a glance.", { phases: [await visual("Held back", LIVE_DATA)] });
    await say("assistant", "", { phases: [await visual("Held back alone", LIVE_DATA)] });
    await say("assistant", "Something went wrong.", { status: "error", phases: [await document("Failed draft")] });
    await say("assistant", "That did not work.", { phases: [{ ...(await document("Dropped")), ok: false } as Phase] });
    await document("No card");
    await visual("No card page");
  });

type Card = { op?: string; title?: string; body: string | null; shownAs?: string; mode?: string };

/** The cards on the share page, message by message, without held-back ones. */
async function pageCards(t: T) {
  const page = (await t
    .withIdentity(as("ann"))
    .query(api.threads.getSharedThread, { shareId: SHARE_ID, sandboxedPreview: true }))!;
  return page.messages.map((message) => ({
    content: message.content,
    cards: message.artifacts.flatMap(({ kind, refId, op }): Card[] => {
      if (kind === "document") {
        const { title, content: body, format: shownAs } = page.documents[refId]!;
        return [{ op, title, body, shownAs }];
      }
      const { title, content: body, runtime: shownAs, kind: mode, dataLocked } = page.visualizations[refId]!;
      return dataLocked ? [] : [{ op, title, body, shownAs, mode }];
    }),
  }));
}

async function continueChat(t: T) {
  const { threadId } = await t
    .withIdentity(as("ann"))
    .mutation(api.threads.forkSharedThread, { shareId: SHARE_ID });
  return threadId as Id<"threads">;
}

/** The copy as its new owner sees it: each message's cards, with what they
 *  open, and the title of every document and visual the chat holds. */
async function copyOf(t: T, threadId: Id<"threads">) {
  return await t.run(async (ctx) => {
    const inChat = <Row extends { threadId: Id<"threads"> }>(row: Row | null) =>
      row?.threadId === threadId ? row : null;
    const messages = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect();
    const cards = await Promise.all(
      messages.map(async (message) => ({
        content: message.content,
        cards: await Promise.all(
          (message.phases ?? []).map(async (phase): Promise<Card> => {
            if (phase.kind === "document") {
              const row = inChat(await ctx.db.get(phase.documentId!));
              const body = row && (await readDocumentBody(ctx, row));
              return { op: phase.op, title: phase.title, body, shownAs: row?.format };
            }
            if (phase.kind !== "html") throw new Error(`Unexpected ${phase.kind} card`);
            const row = inChat(await ctx.db.get(phase.htmlId!));
            const body = row && (await readHtmlBody(ctx, row));
            return { op: phase.op, title: phase.title, body, shownAs: row?.runtime ?? "html", mode: phase.mode };
          }),
        ),
      })),
    );
    const documents = await ctx.db
      .query("documents")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .collect();
    const visuals = await ctx.db
      .query("htmlArtifacts")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .collect();
    return { cards, titles: [...documents, ...visuals].map((row) => row.title).sort() };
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

    const copy = await copyOf(t, await continueChat(t));

    expect(copy.titles).toEqual(["App", "Current name", "Late page", "Page", "Plan"]);
  });

  test("keeps every message the page shows, with the same cards", async () => {
    const t = setup();
    await mixedChat(t);
    const page = await pageCards(t);

    const copy = await copyOf(t, await continueChat(t));

    // A held-back visual leaves its message's words. A message that was only
    // that visual has nothing left to show.
    expect(copy.cards).toEqual(page.filter(({ content, cards }) => content || cards.length > 0));
    expect(copy.cards.map(({ content }) => content)).toEqual([
      "What does this cooler need?",
      "Here is the plan.",
      "Here is the page.",
      "And one made after the link.",
      "A small app too.",
      "One more page.",
      "I changed the plan.",
      "Your jobs at a glance.",
      "That did not work.",
    ]);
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
    expect(turn.threadDocuments.map(({ title }) => title)).toEqual(["Plan"]);
    expect(turn.threadHtmlArtifacts.map(({ title }) => title).sort()).toEqual(["App", "Current name", "Late page", "Page"]);
    for (const title of ["Held back", "Failed draft", "Dropped", "No card", "Working name"]) {
      expect(JSON.stringify(turn)).not.toContain(title);
    }
  });

  test("leaves the shared chat as it was", async () => {
    const t = setup();
    const source = await mixedChat(t);
    const before = await copyOf(t, source);

    await continueChat(t);

    expect(await copyOf(t, source)).toEqual(before);
  });
});
