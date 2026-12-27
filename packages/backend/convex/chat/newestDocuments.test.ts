/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { buildSystemPrompt } from "../prompts";
import schema from "../schema";

/* The prompt shows a chat's documents and pages until its budget runs out
   (48,000 and 60,000 characters), so the ones changed last have to go first. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type Item = { title: string; body: string; changedAt: number };

const chatWith = (t: T, kind: "documents" | "pages", items: Item[]) =>
  t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Walk-in cooler", createdAt: 1, updatedAt: 1 });
    for (const { title, body, changedAt } of items) {
      const row = { threadId, userId: "ann", title, hasContent: true, status: "complete" as const, updatedAt: changedAt };
      if (kind === "documents") {
        await ctx.db.insert("documents", {
          ...row,
          contentId: await ctx.db.insert("documentContents", { content: body }),
        });
      } else {
        await ctx.db.insert("htmlArtifacts", {
          ...row,
          kind: "full",
          contentId: await ctx.db.insert("htmlArtifactContents", { content: body }),
        });
      }
    }
    const message = { threadId, userId: "ann", updatedAt: 1 };
    await ctx.db.insert("messages", { ...message, role: "user", content: "Edit the one you just made.", createdAt: 1 });
    await ctx.db.insert("messages", { ...message, role: "assistant", content: "", status: "streaming", streamId: "s1", createdAt: 2 });
    return threadId;
  }) as Promise<Id<"threads">>;

async function promptFor(t: T) {
  const request = await t.query(internal.inference.getRequestForStream, { streamId: "s1", userId: "ann" });
  return buildSystemPrompt({
    search: false,
    threadDocuments: request.threadDocuments,
    htmlEnabled: true,
    threadHtmlArtifacts: request.threadHtmlArtifacts,
    now: 1,
  });
}

const item = (letter: string, size: number, changedAt: number): Item => ({
  title: `Item ${letter}`,
  body: letter.repeat(size),
  changedAt,
});

describe.each([
  ["documents", 30_000],
  ["pages", 40_000],
] as const)("%s in the prompt", (kind, size) => {
  test("the newest is there in full, and the oldest gives way", async () => {
    const t = setup();
    const [oldest, middle, newest] = [item("x", size, 1), item("y", size, 2), item("z", size, 3)];
    await chatWith(t, kind, [oldest!, middle!, newest!]);

    const prompt = await promptFor(t);

    expect(prompt).toContain(newest!.body);
    expect(prompt).not.toContain(oldest!.body.slice(0, 100));
    expect(prompt).toContain(`- "${oldest!.title}" (`);
  });

  test("an older one that was edited last comes first", async () => {
    const t = setup();
    const edited = item("x", size, 9);
    await chatWith(t, kind, [edited, item("y", size, 2), item("z", size, 3)]);

    expect(await promptFor(t)).toContain(edited.body);
  });

  test("past fifty, the newest still counts", async () => {
    const t = setup();
    await chatWith(t, kind, Array.from({ length: 51 }, (_, i) => ({ title: `Note ${i + 1}.`, body: "Fan.", changedAt: i })));

    const prompt = await promptFor(t);

    expect(prompt).toContain("Note 51.");
    expect(prompt).not.toContain("Note 1.");
  });
});
