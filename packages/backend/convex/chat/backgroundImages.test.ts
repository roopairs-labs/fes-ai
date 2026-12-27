/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

/* An image is painted by a background action, which Convex runs at most once
   and never retries. Its card loads until the action reports back, so an
   action that dies must not leave the card loading for good. */

const modules = import.meta.glob("/convex/**/*.ts");
const IMAGES_API = "https://openrouter.ai/api/v1/images";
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

/** A reply that is still being written and is about to ask for images. */
async function reply(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Cooler", createdAt: now, updatedAt: now });
    const row = { threadId, userId: "bob", createdAt: now, updatedAt: now };
    await ctx.db.insert("messages", { ...row, role: "user", content: "Draw the cooler." });
    const assistantId = await ctx.db.insert("messages", {
      ...row,
      role: "assistant",
      content: "Here it is.",
      status: "streaming",
      streamId: "stream_1",
      createdAt: now + 1,
    });
    return { threadId, assistantId };
  });
}
type Reply = Awaited<ReturnType<typeof reply>>;

const paint = (t: T, { threadId, assistantId }: Reply, prompt = "a cooler", callIdx = 0) =>
  t.mutation(internal.inference.beginImageGeneration, {
    assistantId,
    threadId,
    userId: "bob",
    prompt,
    callIdx,
    contentOffset: 0,
    streamId: "stream_1",
    billingKey: `bill_${callIdx}`,
  });

/** Ends a paint that hasn't started, as if its action died: nothing reports back. */
const kill = (t: T, prompt: string) =>
  t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    const job = jobs.find(({ name, args }) => name.includes("paintImage") && args[0].prompt === prompt);
    await ctx.scheduler.cancel(job!._id);
  });

/** Stops the reply, which a lock waits for, and locks the chat. */
async function lockChat(t: T, { threadId, assistantId }: Reply) {
  await t.run((ctx) => ctx.db.patch(assistantId, { status: "stopped" }));
  const rows = await t.run((ctx) => ctx.db.query("messages").collect());
  await t.withIdentity(BOB).mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: { version: 1, salt: "salt", iterations: 1, passwordWrapped: "iv.key", recoveryWrapped: "iv.key" },
    lockedTitle: "iv.title",
    bodies: rows.map((row) => ({ messageId: row._id, content: "iv.sealed", updatedAt: row.updatedAt })),
  });
}

const cards = async (t: T, { assistantId }: Reply) =>
  ((await t.run((ctx) => ctx.db.get(assistantId)))?.phases ?? []).filter((phase) => phase.kind === "image");

const picture = () => Response.json({ data: [{ b64_json: btoa("picture"), media_type: "image/png" }] });

function stubImages(answer: (init?: RequestInit) => Promise<Response>) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).startsWith(IMAGES_API) ? await answer(init) : new Response("not expected", { status: 400 }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("an image card never loads for good", () => {
  test("a paint that dies shows as failed within minutes", async () => {
    const t = setup();
    const chat = await reply(t);
    stubImages(async () => picture());
    await paint(t, chat);
    await kill(t, "a cooler");
    expect(await cards(t, chat)).toMatchObject([{ pending: true }]);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await eventually(async () => expect(await cards(t, chat)).toMatchObject([{ prompt: "a cooler", ok: false }]));
    expect((await cards(t, chat))[0].pending).toBeUndefined();
  });

  test("a slow paint keeps loading until its picture lands", async () => {
    const t = setup();
    const chat = await reply(t);
    let finish!: (response: Response) => void;
    const slow = new Promise<Response>((resolve) => (finish = resolve));
    const fetch = stubImages(() => slow);
    await paint(t, chat);
    await eventually(() => expect(fetch).toHaveBeenCalled());

    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(await cards(t, chat)).toMatchObject([{ pending: true }]);
    finish(picture());
    await eventually(async () => expect(await cards(t, chat)).toMatchObject([{ ok: true, images: [expect.any(String)] }]));

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await cards(t, chat)).toMatchObject([{ ok: true }]);
  });

  test("one of two paints dying leaves the other alone", async () => {
    const t = setup();
    const chat = await reply(t);
    let finish!: (response: Response) => void;
    const slow = new Promise<Response>((resolve) => (finish = resolve));
    const fetch = stubImages(() => slow);
    await paint(t, chat, "a cooler", 0);
    await paint(t, chat, "a freezer", 1);
    await kill(t, "a cooler");
    await eventually(() => expect(fetch).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await eventually(async () =>
      expect(await cards(t, chat)).toMatchObject([
        { prompt: "a cooler", ok: false },
        { prompt: "a freezer", pending: true },
      ]),
    );
    finish(picture());
    await eventually(async () =>
      expect(await cards(t, chat)).toMatchObject([
        { prompt: "a cooler", ok: false },
        { prompt: "a freezer", ok: true },
      ]),
    );
  });

  test("the image request has a time limit", async () => {
    const t = setup();
    const chat = await reply(t);
    const limits = vi.spyOn(AbortSignal, "timeout");
    let signal: AbortSignal | null | undefined;
    stubImages(async (init) => {
      signal = init?.signal;
      return picture();
    });
    await paint(t, chat);
    await eventually(async () => expect(await cards(t, chat)).toMatchObject([{ ok: true }]));
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(limits.mock.calls.flat().some((ms) => ms >= 2 * MINUTE && ms <= 10 * MINUTE)).toBe(true);
  });
});

describe("a locked chat keeps nothing readable", () => {
  test("an image that finishes after the lock isn't saved", async () => {
    const t = setup();
    const chat = await reply(t);
    const fetch = stubImages(async () => {
      await lockChat(t, chat);
      return picture();
    });
    await paint(t, chat);
    await eventually(() => expect(fetch).toHaveBeenCalled());
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const row = await t.run((ctx) => ctx.db.get(chat.assistantId));
    expect(row?.content).toBe("iv.sealed");
    expect(row?.phases).toEqual([]);
  });

  test("an image asked for just before the lock doesn't start", async () => {
    const t = setup();
    const chat = await reply(t);
    const fetch = stubImages(async () => picture());
    await lockChat(t, chat);
    await paint(t, chat);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await cards(t, chat)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
