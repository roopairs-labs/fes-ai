/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* A chat's title is written by a background action, which Convex runs at most
   once and never retries. The sidebar shimmers, and "Regenerate title" is off,
   until the action reports back. */

const modules = import.meta.glob("/convex/**/*.ts");
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const BOB = { subject: "bob", tokenIdentifier: "test|bob" };
const MINUTE = 60_000;

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const titled = (t: T, threadId: Id<"threads">) =>
  t.run(async (ctx) => {
    const thread = await ctx.db.get(threadId);
    return { title: thread?.title, titleStatus: thread?.titleStatus };
  });

/** Bob's first message in a new chat. */
const send = (t: T) => t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "The walk-in is at 50F" });

/** A chat that already has its title. */
const namedChat = (t: T) =>
  t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Walk-in at 50F",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
    });
    const messageId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "user",
      content: "The walk-in is at 50F",
      createdAt: now,
      updatedAt: now,
    });
    return { threadId, messageId };
  });

/** Ends every title job that hasn't started, as if its action died. */
const killTitles = (t: T) =>
  t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    const titles = jobs.filter(({ name, state }) => /ThreadTitle$/.test(name) && state.kind === "pending");
    for (const job of titles) await ctx.scheduler.cancel(job._id);
    return titles.length;
  });

/** Answers title requests with `answer` and refuses every other request. */
function stubTitles(answer: (init?: RequestInit) => Promise<string>) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== CHAT_COMPLETIONS || !String(init?.body).includes("flash-lite")) {
      return new Response("not expected", { status: 400 });
    }
    return Response.json({
      id: "gen-1",
      object: "chat.completion",
      created: 1,
      model: "test/model",
      choices: [{ index: 0, message: { role: "assistant", content: await answer(init) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, cost: 0 },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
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

describe("a title never shimmers for good", () => {
  test("a new chat whose title job dies keeps the title from its first message", async () => {
    const t = setup();
    stubTitles(async () => "unused");
    const { threadId } = await send(t);
    const before = await titled(t, threadId);
    expect(before.titleStatus).toBe("generating");
    expect(await killTitles(t)).toBe(1);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await eventually(async () => expect(await titled(t, threadId)).toEqual({ ...before, titleStatus: "ready" }));
  });

  test("an edited first message whose title job dies keeps the title from the edit", async () => {
    const t = setup();
    stubTitles(async () => "unused");
    const { threadId, messageId } = await namedChat(t);
    await t.withIdentity(BOB).mutation(api.messages.updateUserMessage, { threadId, messageId, content: "The freezer is at 20F" });
    const edited = await titled(t, threadId);
    expect(edited).toMatchObject({ title: expect.stringContaining("Freezer"), titleStatus: "generating" });
    expect(await killTitles(t)).toBe(1);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await eventually(async () => expect(await titled(t, threadId)).toEqual({ ...edited, titleStatus: "ready" }));
  });

  test("a new title that was asked for and dies leaves the old one", async () => {
    const t = setup();
    stubTitles(async () => "unused");
    const { threadId } = await namedChat(t);
    await t.withIdentity(BOB).mutation(api.threads.regenerateTitle, { threadId });
    expect(await killTitles(t)).toBe(1);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await eventually(async () => expect(await titled(t, threadId)).toEqual({ title: "Walk-in at 50F", titleStatus: "ready" }));
  });

  test("the title request has a time limit", async () => {
    const t = setup();
    const { threadId } = await namedChat(t);
    const limits = vi.spyOn(AbortSignal, "timeout");
    let signal: AbortSignal | null | undefined;
    stubTitles(async (init) => {
      signal = init?.signal;
      return "Warm walk-in";
    });
    await t.withIdentity(BOB).mutation(api.threads.regenerateTitle, { threadId });
    await eventually(async () => expect(await titled(t, threadId)).toEqual({ title: "Warm walk-in", titleStatus: "ready" }));
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(limits.mock.calls.flat().some((ms) => ms > 0 && ms <= MINUTE)).toBe(true);
  });
});

describe("a name its owner gave the chat stays", () => {
  const rename = (t: T, threadId: Id<"threads">) =>
    t.withIdentity(BOB).mutation(api.threads.updateThread, { threadId, title: "Line 2 walk-in" });
  const kept = { title: "Line 2 walk-in", titleStatus: "ready" };

  /** Title requests stay unanswered until the test answers them. */
  function heldTitle() {
    let answer: ((title: string) => void) | undefined;
    stubTitles(() => new Promise((resolve) => (answer = resolve)));
    return {
      asked: () => eventually(() => expect(answer).toBeDefined()),
      answer: (title: string) => answer!(title),
    };
  }

  const titleJobsDone = (t: T) =>
    eventually(async () => {
      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      const titles = jobs.filter(({ name }) => /ThreadTitle$/.test(name));
      expect(titles.map(({ state }) => state.kind)).toEqual(["success"]);
    });

  test.each([
    ["the first automatic one", async (t: T) => (await send(t)).threadId],
    [
      "a new one that was asked for",
      async (t: T) => {
        const { threadId } = await namedChat(t);
        await t.withIdentity(BOB).mutation(api.threads.regenerateTitle, { threadId });
        return threadId;
      },
    ],
  ])("when %s arrives after it", async (_name, ask) => {
    const t = setup();
    const held = heldTitle();
    const threadId = await ask(t);
    await held.asked();
    await rename(t, threadId);
    held.answer("Warm walk-in");
    await titleJobsDone(t);
    expect(await titled(t, threadId)).toEqual(kept);
  });
});
