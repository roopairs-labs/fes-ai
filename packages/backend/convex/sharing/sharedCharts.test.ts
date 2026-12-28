/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

/* A chart is part of the reply it's in, so a shared chat keeps it: on the share
   page and in a continued chat. One that reads live numbers from a connected
   app is held back, like a visual that does. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

type Phase = NonNullable<Doc<"messages">["phases"]>[number];
type Chart = NonNullable<Extract<Phase, { kind: "chart" }>["chart"]>;

const chart = (title: string, rest: Partial<Chart> = {}): Chart => ({
  type: "bar",
  title,
  categories: ["Store 12", "Store 14"],
  series: [{ name: "Budget left", values: [1200, null] }],
  format: "currency",
  currency: "USD",
  ...rest,
});
const LIVE = chart("Open jobs", {
  categories: ["Acme Diner"],
  binding: { integration: "Field Mail", tool: "list_jobs", categoryField: "site" },
});

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** Gus shares a chat with these replies, one after each question. */
async function sharedChat(t: T, replies: { content: string; phases: Phase[] }[]) {
  const threadId = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Budgets", createdAt: 1, updatedAt: 1 });
    const chat = { threadId, userId: "gus" };
    for (const [index, reply] of replies.entries()) {
      const at = { createdAt: index * 2 + 1, updatedAt: index * 2 + 1 };
      await ctx.db.insert("messages", { ...chat, ...at, role: "user", content: `Question ${index + 1}` });
      await ctx.db.insert("messages", { ...chat, ...reply, role: "assistant", status: "complete", createdAt: at.createdAt + 1, updatedAt: at.createdAt + 1 });
    }
    return threadId;
  });
  return (await t.withIdentity(as("gus")).mutation(api.threads.shareThread, { threadId })).shareId;
}

const page = async (t: T, shareId: string) => (await t.query(api.threads.getSharedThread, { shareId }))!;

async function continueChat(t: T, person: string, shareId: string) {
  const { threadId } = await t.withIdentity(as(person)).mutation(api.threads.forkSharedThread, { shareId });
  return threadId as Id<"threads">;
}

const repliesOf = async (t: T, threadId: Id<"threads">) =>
  (await t.run((ctx) => ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect()))
    .filter(({ role }) => role === "assistant")
    .map(({ content, phases }) => ({ content, phases }));

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const BUDGET = chart("Repair budget left");
const VISITS = chart("Visits");
const drawn = (spec: Chart, contentOffset?: number): Phase => ({
  kind: "chart",
  chart: spec,
  ...(contentOffset === undefined ? {} : { contentOffset }),
});
const REPLIES = [
  { content: "Store 14 has none left. Call before you book.", phases: [{ kind: "thought", durationMs: 5, text: "Thinking" }, drawn(BUDGET, 23)] as Phase[] },
  { content: "", phases: [drawn(VISITS)] },
];

test("the share page has each chart, where it was in the reply", async () => {
  const t = setup();
  const { messages } = await page(t, await sharedChat(t, REPLIES));

  expect(messages.filter(({ role }) => role === "assistant").map(({ content, charts }) => ({ content, charts }))).toEqual([
    { content: REPLIES[0]!.content, charts: [{ chart: BUDGET, contentOffset: 23, index: 1 }] },
    { content: "", charts: [{ chart: VISITS, contentOffset: null, index: 0 }] },
  ]);
});

test("a continued chat has them too, and so does one continued from that", async () => {
  const t = setup();
  const copy = await continueChat(t, "ann", await sharedChat(t, REPLIES));
  const again = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId: copy });
  const copies = [await repliesOf(t, copy), await repliesOf(t, await continueChat(t, "bo", again.shareId))];

  const kept = [
    { content: REPLIES[0]!.content, phases: [drawn(BUDGET, 23)] },
    { content: "", phases: [drawn(VISITS)] },
  ];
  expect(copies).toEqual([kept, kept]);
});

test("a chart that reads live numbers is held back: the page says so, and a copy leaves it out", async () => {
  const t = setup();
  const shareId = await sharedChat(t, [{ content: "Here are the open jobs.", phases: [drawn(LIVE, 0)] }]);

  const shared = await page(t, shareId);
  const [held] = shared.messages.at(-1)!.artifacts;
  expect(shared.visualizations[held!.refId]).toMatchObject({ title: "Open jobs", content: "", dataLocked: true });
  expect(held).toMatchObject({ kind: "html", contentOffset: 0 });

  const copies = await repliesOf(t, await continueChat(t, "ann", shareId));
  expect(copies).toEqual([{ content: "Here are the open jobs.", phases: [] }]);
  for (const text of [JSON.stringify(shared), JSON.stringify(copies)]) {
    for (const detail of ["Acme Diner", "Field Mail", "list_jobs"]) expect(text).not.toContain(detail);
  }
});

test("a chart that was never finished is in neither", async () => {
  const t = setup();
  const shareId = await sharedChat(t, [{ content: "", phases: [{ kind: "chart", pending: true }] }]);

  expect((await page(t, shareId)).messages.map(({ role }) => role)).toEqual(["user"]);
  expect(await repliesOf(t, await continueChat(t, "ann", shareId))).toEqual([]);
});
