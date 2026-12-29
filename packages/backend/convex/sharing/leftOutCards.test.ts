/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { withLeftOutNotes } from "./leftOutCards";

/* A shared chat doesn't show company lists and the like. It says one was there,
   and nothing that was in it. */

const modules = import.meta.glob("/convex/**/*.ts");
const GUS = { subject: "gus", tokenIdentifier: "test|gus" };
const ANN = { subject: "ann", tokenIdentifier: "test|ann" };
type Phase = NonNullable<Doc<"messages">["phases"]>[number];

// Words, because a row's timestamp or id can hold any run of digits.
const SECRET = "Bay Master, PHONEWORD, near ZIPWORD";
const fes = { input: { zip: "ZIPWORD" }, output: SECRET };

/** Gus shares a chat with one reply, which has these cards. */
async function sharedChat(phases: Phase[], content = "The list above has their numbers.") {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const threadId = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Coolers", createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("messages", {
      threadId,
      userId: "gus",
      role: "assistant",
      status: "complete",
      content,
      phases,
      createdAt: 1,
      updatedAt: 1,
    });
    return threadId;
  });
  const { shareId } = await t.withIdentity(GUS).mutation(api.threads.shareThread, { threadId });
  return { t, shareId };
}

/** What the share page has for a reply with these cards. */
async function shared(phases: Phase[], content?: string) {
  const { t, shareId } = await sharedChat(phases, content);
  return (await t.query(api.threads.getSharedThread, { shareId }))!;
}

/** What Ann gets when she continues that chat. */
async function continued(phases: Phase[], content?: string) {
  const { t, shareId } = await sharedChat(phases, content);
  const ann = t.withIdentity(ANN);
  const { threadId } = await ann.mutation(api.threads.forkSharedThread, { shareId });
  const replies = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId as Id<"threads">))
      .collect(),
  );
  return { t, ann, threadId: threadId as Id<"threads">, replies };
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

test("a card that isn't shown is named where it was, without a word of what it said", async () => {
  const page = await shared([
    { kind: "fes_listings", fes, contentOffset: 0 },
    { kind: "fes_listings", fes, contentOffset: 0 },
    { kind: "fes_products", fes, contentOffset: 14 },
    { kind: "weather", place: SECRET, contentOffset: 14 },
    { kind: "fes_company", fes },
  ]);

  expect(page.messages[0]!.leftOut).toEqual([
    { name: "Company list", contentOffset: 0, index: 0 },
    { name: "Product list", contentOffset: 14, index: 2 },
    { name: "Weather", contentOffset: 14, index: 3 },
    { name: "Company profile", contentOffset: null, index: 4 },
  ]);
  for (const detail of ["Bay Master", "PHONEWORD", "ZIPWORD"]) expect(JSON.stringify(page)).not.toContain(detail);
});

test("thinking, sources, apps, requests to act and cards that never came aren't mentioned", async () => {
  const page = await shared([
    { kind: "thought", durationMs: 5, text: SECRET },
    { kind: "search", sources: 1, query: SECRET },
    { kind: "history", query: SECRET, matches: 2 },
    { kind: "mcp", server: "Field Mail", tool: "send_mail", ok: true },
    { kind: "fes_listings", error: SECRET },
    { kind: "fes_listings", pending: true },
  ]);

  expect(page.messages[0]!.leftOut).toEqual([]);
  expect(JSON.stringify(page)).not.toMatch(/Bay Master|Field Mail|send_mail/);
});

test("a reply that is only such a card still shows that it was there", async () => {
  const page = await shared([{ kind: "fes_locator", fes }], "");
  expect(page.messages.map(({ leftOut }) => leftOut)).toEqual([[{ name: "Company list", contentOffset: null, index: 0 }]]);
});

test("a continued chat has a line where the card was, without a word of what it said", async () => {
  const { replies } = await continued([
    { kind: "fes_listings", fes, contentOffset: 0 },
    { kind: "fes_listings", fes, contentOffset: 0 },
  ]);

  expect(replies.map(({ content }) => content)).toEqual([
    "*Company list. Hidden in shared chats.*\n\nThe list above has their numbers.",
  ]);
  for (const detail of ["Bay Master", "PHONEWORD", "ZIPWORD"]) expect(JSON.stringify(replies)).not.toContain(detail);
});

test("a reply that is only such a card is in the continued chat too", async () => {
  const { replies } = await continued([{ kind: "fes_locator", fes }], "");
  expect(replies.map(({ content }) => content)).toEqual(["*Company list. Hidden in shared chats.*"]);
});

test("FES AI is told that nobody wrote that line", async () => {
  const { t, ann, threadId } = await continued([{ kind: "fes_listings", fes, contentOffset: 0 }]);
  const { streamId } = await ann.mutation(api.messages.sendUserMessage, { threadId, content: "Who is closest?" });
  const { messages } = await t.query(internal.inference.getRequestForStream, { streamId, userId: "ann" });

  const sent = JSON.stringify(messages);
  expect(sent).toContain("*Company list. Hidden in shared chats.*");
  expect(sent).toContain("a mark the app left where it took something out: nobody wrote it");
});

test("the other cards keep their places around the lines", () => {
  const file = (contentOffset?: number): Phase => ({ kind: "document", op: "create", ok: true, contentOffset });
  const [first, second] = ["Here they are.", "\n\nAnd the plan."];
  const reply = withLeftOutNotes(first + second, [
    file(0),
    { kind: "fes_listings", fes, contentOffset: first.length },
    file(first.length),
    { kind: "weather", place: SECRET, contentOffset: first.length },
    file((first + second).length),
    file(),
  ]);

  const list = `${first}\n\n*Company list. Hidden in shared chats.*`;
  const weather = `${list}\n\n*Weather. Hidden in shared chats.*`;
  expect(reply.content).toBe(weather + second);
  expect(reply.phases.map(({ contentOffset }) => contentOffset)).toEqual([
    0,
    list.length,
    (weather + second).length,
    undefined,
  ]);
});
