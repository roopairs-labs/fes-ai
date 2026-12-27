/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { createDocumentBody, createHtmlBody } from "../artifactContent";
import schema from "../schema";

/* A copy of a chat, a branch or a shared chat someone continues, has its own
   copies of the files. They act like files made in the chat itself: the Files
   menu lists them oldest first, and rolling back past the reply that made one
   removes it. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const SHARE_ID = "sharedchat01";

type Phase = NonNullable<Doc<"messages">["phases"]>[number];

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** gus's chat: a first reply that makes two files, a second that makes two
 *  more, one that makes a file and then fails, and a last that changes the
 *  first file. */
async function firstChat(t: T): Promise<Id<"threads">> {
  return await t.run(async (ctx) => {
    let at = Date.now() - 60_000;
    const threadId = await ctx.db.insert("threads", {
      userId: "gus",
      title: "Walk-in cooler",
      shareId: SHARE_ID,
      createdAt: at,
      updatedAt: at,
    });
    const say = async (role: "user" | "assistant", content: string) => {
      at += 1000;
      return await ctx.db.insert("messages", {
        threadId,
        userId: "gus",
        role,
        content,
        createdAt: at,
        updatedAt: at,
        ...(role === "assistant" ? { status: "complete" as const } : {}),
      });
    };
    const file = { threadId, userId: "gus", hasContent: true, status: "complete" as const };
    const document = async (createdByMessageId: Id<"messages">, title: string): Promise<Phase> => ({
      kind: "document",
      op: "create",
      ok: true,
      title,
      documentId: await ctx.db.insert("documents", {
        ...file,
        title,
        contentId: await createDocumentBody(ctx as MutationCtx, `Text of ${title}`),
        createdByMessageId,
        updatedAt: (at += 10),
      }),
    });
    const page = async (createdByMessageId: Id<"messages">, title: string): Promise<Phase> => ({
      kind: "html",
      op: "create",
      ok: true,
      title,
      mode: "full",
      htmlId: await ctx.db.insert("htmlArtifacts", {
        ...file,
        kind: "full",
        title,
        contentId: await createHtmlBody(ctx as MutationCtx, `<p>${title}</p>`),
        createdByMessageId,
        updatedAt: (at += 10),
      }),
    });

    await say("user", "What does this cooler need?");
    const first = await say("assistant", "Here is a plan.");
    const plan = await document(first, "Plan");
    await ctx.db.patch(first, { phases: [plan, await page(first, "Chart")] });
    await say("user", "And a checklist?");
    const second = await say("assistant", "Here you go.");
    await ctx.db.patch(second, { phases: [await document(second, "Checklist"), await page(second, "Timer")] });
    await say("user", "And a note to the customer?");
    const failed = await say("assistant", "The model stopped responding.");
    await ctx.db.patch(failed, { status: "error", phases: [await document(failed, "Half a note")] });
    await say("user", "Make the plan shorter.");
    const third = await say("assistant", "Done.");
    await ctx.db.patch(third, { phases: [{ ...plan, op: "edit", editCount: 1 } as Phase] });
    return threadId;
  });
}

const messagesOf = (t: T, threadId: Id<"threads">) =>
  t.run((ctx) =>
    ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect(),
  );

const copies = {
  "a branch": async (t: T) => {
    const threadId = await firstChat(t);
    const messageId = (await messagesOf(t, threadId)).at(-1)!._id;
    const branch = await t.withIdentity(as("gus")).mutation(api.threads.branchThread, { threadId, messageId });
    return { userId: "gus", threadId: branch.threadId as Id<"threads"> };
  },
  "a continued chat": async (t: T) => {
    await firstChat(t);
    const copy = await t.withIdentity(as("ann")).mutation(api.threads.forkSharedThread, { shareId: SHARE_ID });
    return { userId: "ann", threadId: copy.threadId as Id<"threads"> };
  },
};

describe.each(Object.entries(copies))("%s", (_name, copy) => {
  const filesMenu = async (t: T, { userId, threadId }: Awaited<ReturnType<typeof copy>>) => {
    const { documents, visualizations } = await t
      .withIdentity(as(userId))
      .query(api.threads.getThreadArtifacts, { threadId, sandboxedPreview: true });
    return [...documents, ...visualizations].map(({ title }) => title);
  };
  const rollBackTo = async (t: T, { userId, threadId }: Awaited<ReturnType<typeof copy>>, content: string) => {
    const { _id: messageId } = (await messagesOf(t, threadId)).find((message) => message.content === content)!;
    await t.withIdentity(as(userId)).mutation(api.threads.rollbackToMessage, { threadId, messageId });
  };

  test("lists its files oldest first", async () => {
    const t = setup();
    expect(await filesMenu(t, await copy(t))).toEqual(["Plan", "Checklist", "Chart", "Timer"]);
  });

  test("leaves out a file that only a failed reply shows", async () => {
    const t = setup();
    expect(await filesMenu(t, await copy(t))).not.toContain("Half a note");
  });

  test("loses the files of a reply that is rolled back, and no others", async () => {
    const t = setup();
    const chat = await copy(t);

    await rollBackTo(t, chat, "Here you go.");
    expect((await filesMenu(t, chat)).sort()).toEqual(["Chart", "Checklist", "Plan", "Timer"]);

    await rollBackTo(t, chat, "Here is a plan.");
    expect((await filesMenu(t, chat)).sort()).toEqual(["Chart", "Plan"]);

    await rollBackTo(t, chat, "What does this cooler need?");
    expect(await filesMenu(t, chat)).toEqual([]);
  });
});
