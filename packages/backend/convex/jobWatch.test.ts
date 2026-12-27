/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "./_generated/api";
import { settleIfJobDies } from "./jobWatch";
import schema from "./schema";

const modules = import.meta.glob("/convex/**/*.ts");
const MINUTE = 60_000;

vi.setConfig({ testTimeout: 30_000 });
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

/** A watched title job. The chat is called "settled" if its job is given up on. */
async function watchedJob(answer: () => Promise<Response>) {
  const t = convexTest(schema, modules);
  const fetch = vi.fn(answer);
  vi.stubGlobal("fetch", fetch);
  const { threadId, job } = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "waiting", createdAt: now, updatedAt: now });
    const job = await ctx.scheduler.runAfter(0, internal.inference.generateThreadTitle, { threadId, prompt: "Walk-in" });
    await settleIfJobDies(ctx, job, internal.inference.finishTitleRegeneration, { threadId, title: "settled" });
    return { threadId, job };
  });
  return {
    started: () => eventually(() => expect(fetch).toHaveBeenCalled()),
    kill: () => t.run((ctx) => ctx.scheduler.cancel(job)),
    title: async () => (await t.run((ctx) => ctx.db.get(threadId)))?.title,
    waiting: async () => {
      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      return jobs.filter(({ state }) => state.kind === "pending").length;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  for (const method of ["error", "warn", "log"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a job is left alone while it runs, and settled once it dies", async () => {
  const watched = await watchedJob(() => new Promise<Response>(() => {}));
  await watched.started();
  await vi.advanceTimersByTimeAsync(3 * MINUTE);
  await eventually(async () => expect(await watched.waiting()).toBe(1));
  expect(await watched.title()).toBe("waiting");

  await watched.kill();
  await vi.advanceTimersByTimeAsync(MINUTE);
  await eventually(async () => expect(await watched.title()).toBe("settled"));
  expect(await watched.waiting()).toBe(0);
});

test("a job that finishes is never settled, and the checks stop", async () => {
  const watched = await watchedJob(async () => new Response("no", { status: 400 }));
  await eventually(async () => expect(await watched.title()).toBe("Walk-in"));
  await vi.advanceTimersByTimeAsync(MINUTE);
  await eventually(async () => expect(await watched.waiting()).toBe(0));
  expect(await watched.title()).toBe("Walk-in");
});
