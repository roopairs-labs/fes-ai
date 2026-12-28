/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Undo keeps a chat, whatever other tabs still have on its way. */

const modules = import.meta.glob("/convex/**/*.ts");
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const threadId = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Warm cooler", ...at });
    await ctx.db.insert("messages", { threadId, userId: "ann", role: "user", content: "It hums", ...at });
    return threadId;
  });
  const as = (subject: string) => t.withIdentity({ subject, tokenIdentifier: `test|${subject}` });
  return {
    t,
    threadId,
    rows: () =>
      t.run(async (ctx) => {
        const tables = ["threads", "messages", "threadDeletions"] as const;
        return Object.fromEntries(
          await Promise.all(tables.map(async (table) => [table, (await ctx.db.query(table).collect()).length])),
        );
      }),
    /** Ann's tabs. `pressedAt` is earlier than now on a slow connection. */
    start: (attempt: string, pressedAt = Date.now(), who = "ann", clock?: string) =>
      as(who).mutation(api.threadDeletion.start, { threadId, attempt, pressedAt, clock }),
    undo: (pressedAt = Date.now(), who = "ann", clock?: string) =>
      as(who).mutation(api.threadDeletion.undo, { threadId, pressedAt, clock }),
    finish: (attempt?: string) => as("ann").mutation(api.threads.deleteThread, { threadId, attempt }),
  };
}

const KEPT = { threads: 1, messages: 1, threadDeletions: 1 };
const GONE = { threads: 0, messages: 0, threadDeletions: 0 };
const wait = (ms: number) => vi.advanceTimersByTime(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("a delete goes through when nothing was pressed since, and leaves nothing behind", async () => {
  const { start, finish, rows } = await setup();
  expect(await start("a")).toBe(true);
  wait(20 * SECOND);
  expect(await finish("a")).toBe(true);
  expect(await rows()).toEqual(GONE);
});

test("Undo in one tab ends the delete of every tab", async () => {
  const { start, undo, finish, rows } = await setup();
  await start("a");
  wait(5 * SECOND);
  await start("b");
  wait(SECOND);
  await undo();
  expect(await finish("a")).toBe(false);
  expect(await finish("b")).toBe(false);
  await expect(finish()).rejects.toThrow("another tab");
  expect(await rows()).toEqual(KEPT);
});

test("while one tab still offers Undo, another tab's older delete can't take the chat", async () => {
  const { start, undo, finish, rows } = await setup();
  await start("a");
  wait(15 * SECOND);
  await start("b");
  wait(5 * SECOND);
  expect(await finish("a")).toBe(false);
  await undo();
  wait(15 * SECOND);
  expect(await finish("b")).toBe(false);
  expect(await rows()).toEqual(KEPT);
});

test("a delete pressed before Undo that gets here after it does nothing", async () => {
  const { start, undo, finish, rows } = await setup();
  await start("a");
  const pressed = Date.now();
  wait(2 * SECOND);
  await undo();
  wait(3 * SECOND);
  expect(await start("slow", pressed)).toBe(false);
  expect(await finish("slow")).toBe(false);
  expect(await rows()).toEqual(KEPT);
});

test("a chat that was brought back can be deleted again", async () => {
  const { start, undo, finish, rows } = await setup();
  await start("a");
  await undo();
  expect(await start("again")).toBe(true);
  expect(await finish("a")).toBe(false);
  expect(await finish("again")).toBe(true);
  expect(await rows()).toEqual(GONE);
});

test("Undo counts, and the next delete too, from a computer whose clock is wrong", async () => {
  const { start, undo, finish, rows } = await setup();
  for (const wrong of [-60 * MINUTE, 60 * MINUTE]) {
    await start("a");
    await undo(Date.now() + wrong);
    expect(await finish("a")).toBe(false);
    wait(SECOND);
    expect(await start("next")).toBe(true);
    await undo();
    wait(SECOND);
  }
  expect(await rows()).toEqual(KEPT);
});

for (const wrong of [-60 * MINUTE, -5 * SECOND, 5 * SECOND, 60 * MINUTE]) {
  test(`in one browser the later press wins, with its clock ${wrong / SECOND} seconds off`, async () => {
    const { start, undo, finish, rows } = await setup();
    const here = () => Date.now() + wrong;
    const pressed = here();
    wait(SECOND);
    await undo(here(), "ann", "laptop");
    wait(SECOND);
    expect(await start("slow", pressed, "ann", "laptop")).toBe(false);
    expect(await finish("slow")).toBe(false);
    expect(await rows()).toEqual(KEPT);

    expect(await start("next", here(), "ann", "laptop")).toBe(true);
    await undo(here(), "ann", "laptop");
    wait(SECOND);
    expect(await start("elsewhere", Date.now(), "ann", "phone")).toBe(true);
    expect(await finish("elsewhere")).toBe(true);
  });
}

test("a tab from before the release deletes as before, but not right after a newer tab was used", async () => {
  const untouched = await setup();
  expect(await untouched.finish()).toBe(true);
  expect(await untouched.rows()).toEqual({ ...GONE });

  const { start, finish, rows } = await setup();
  await start("a");
  wait(9 * MINUTE);
  await expect(finish()).rejects.toThrow("another tab");
  expect(await rows()).toEqual(KEPT);
  wait(2 * MINUTE);
  expect(await finish()).toBe(true);
});

test("only the chat's owner can press either", async () => {
  const { start, undo, rows } = await setup();
  await expect(start("b", Date.now(), "bo")).rejects.toThrow("no longer exists");
  await expect(undo(Date.now(), "bo")).rejects.toThrow("no longer exists");
  expect(await rows()).toEqual({ ...KEPT, threadDeletions: 0 });
});
