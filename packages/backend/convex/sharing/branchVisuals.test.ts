/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { createHtmlBody } from "../artifactContent";
import schema from "../schema";

/* A branch is a copy of the owner's own chat, so each visual in it opens and
   shares the way it does in the chat it came from. */

const modules = import.meta.glob("/convex/**/*.ts");
const ann = {
  subject: "ann",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|ann",
};

async function branchedChat() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const source = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler",
      createdAt: now,
      updatedAt: now,
    });
    const visual = async (title: string, rest: Partial<Doc<"htmlArtifacts">> = {}) => ({
      kind: "html" as const,
      op: "create" as const,
      ok: true,
      title,
      htmlId: await ctx.db.insert("htmlArtifacts", {
        threadId,
        userId: "ann",
        kind: "full",
        title,
        contentId: await createHtmlBody(ctx as MutationCtx, `Body of ${title}`),
        hasContent: true,
        status: "complete",
        updatedAt: now,
        ...rest,
      }),
    });
    const messageId = await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "assistant",
      content: "Here they are.",
      status: "complete",
      phases: [
        await visual("Page"),
        await visual("App", { runtime: "react", kind: "inline" }),
        await visual("Jobs", {
          runtime: "react",
          bindings: [{ id: "jobs", integration: "Field Mail", tool: "list_jobs" }],
        }),
      ],
      createdAt: now,
      updatedAt: now,
    });
    return { threadId, messageId };
  });
  const asAnn = t.withIdentity(ann);
  const branch = await asAnn.mutation(api.threads.branchThread, source);
  return { t, asAnn, source: source.threadId, branch: branch.threadId as Id<"threads"> };
}

test("each visual opens in the branch the way it does in the first chat", async () => {
  const { t, asAnn, source, branch } = await branchedChat();
  const opened = async (threadId: Id<"threads">) => {
    const rows = await t.run((ctx) =>
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q) => q.eq("threadId", threadId))
        .collect(),
    );
    return await Promise.all(
      rows.map(async ({ _id }) => {
        const visual = await asAnn.query(api.html.getHtmlArtifact, { htmlId: _id, sandboxedPreview: true });
        const { title, content, kind, runtime, bindings } = visual!;
        return { title, content, kind, runtime, bindings };
      }),
    );
  };

  expect(await opened(branch)).toEqual(await opened(source));
});

test("a shared branch shows its visuals the way the first chat's page does", async () => {
  const { t, asAnn, source, branch } = await branchedChat();
  const shown = async (threadId: Id<"threads">) => {
    const { shareId } = await asAnn.mutation(api.threads.shareThread, { threadId });
    const page = await t.query(api.threads.getSharedThread, { shareId, sandboxedPreview: true });
    return Object.values(page!.visualizations).map(({ shortId: _link, ...visual }) => visual);
  };

  const firstPage = await shown(source);
  expect(firstPage.map(({ dataLocked }) => dataLocked)).toEqual([false, false, true]);
  expect(await shown(branch)).toEqual(firstPage);
});
