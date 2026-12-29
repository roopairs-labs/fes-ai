/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { createGenerateImageTool } from "../inference/generateImage";
import schema from "../schema";

/** How many more saves of a finished picture fail the way Convex fails one that
 *  kept colliding with other changes to the same message. */
const collisions = vi.hoisted(() => ({ left: 0 }));
vi.mock("/convex/uploads/ownership.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../uploads/ownership")>();
  const markAttached: typeof original.markAttached = async (...args) => {
    if (collisions.left > 0) {
      collisions.left -= 1;
      throw new Error(
        'Documents read from or written to the "messages" table changed while this mutation was being run and on every subsequent retry.',
      );
    }
    await original.markAttached(...args);
  };
  return { ...original, markAttached };
});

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
const kill = (t: T, callIdx: number) =>
  t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    const job = jobs.find(({ name, args }) => name.includes("paintImage") && args[0].callIdx === callIdx);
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
    await kill(t, 0);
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
    await kill(t, 0);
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

describe("a picture finds its own card", () => {
  const { paintImage, checkPaint } = internal.imageWorker;

  test("when the reply asked for the same thing twice", async () => {
    const t = setup();
    const chat = await reply(t);
    stubImages(async () => picture());
    await paint(t, chat, "a cooler", 0);
    await paint(t, chat, "a cooler", 1);
    await kill(t, 0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await cards(t, chat)).toEqual([
      { kind: "image", prompt: "a cooler", contentOffset: 0, ok: false, error: expect.any(String) },
      expect.objectContaining({ prompt: "a cooler", ok: true, images: [expect.any(String)] }),
    ]);
  });

  test("and is made from what the card says", async () => {
    const t = setup();
    const chat = await reply(t);
    const asked: string[] = [];
    stubImages(async (init) => {
      asked.push((JSON.parse(String(init?.body)) as { prompt: string }).prompt);
      return picture();
    });
    await paint(t, chat, "a cooler", 0);
    await paint(t, chat, "a freezer", 1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(asked.sort()).toEqual(["a cooler", "a freezer"]);
  });

  test("and the card's number goes once it settles", async () => {
    const t = setup();
    const chat = await reply(t);
    const answers = [picture(), new Response("Busy", { status: 503 })];
    stubImages(async () => answers.shift()!);
    await paint(t, chat, "a cooler", 0);
    await paint(t, chat, "a freezer", 1);
    expect(await cards(t, chat)).toMatchObject([{ callIdx: 0 }, { callIdx: 1 }]);

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const settled = await cards(t, chat);
    expect(settled.map(({ ok }) => ok).sort()).toEqual([false, true]);
    for (const card of settled) expect(card).not.toHaveProperty("callIdx");
  });

  test("in the order the reply asked", async () => {
    const t = setup();
    const chat = await reply(t);
    stubImages(async () => picture());
    // Both cards are open before either request is read.
    const open = { kind: "image" as const, contentOffset: 0, pending: true };
    await t.run((ctx) => ctx.db.patch(chat.assistantId, { phases: [open, open] }));
    await paint(t, chat, "a cooler", 0);
    await paint(t, chat, "a freezer", 1);

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await cards(t, chat)).toMatchObject([{ prompt: "a cooler", ok: true }, { prompt: "a freezer", ok: true }]);
  });

  test.each(["before", "after"])("when the request right %s it was refused", async (place) => {
    const t = setup();
    const chat = await reply(t);
    stubImages(async () => picture());
    // Both cards are open before either request is read.
    const open = { kind: "image" as const, contentOffset: 0, pending: true };
    await t.run((ctx) => ctx.db.patch(chat.assistantId, { phases: [open, open] }));
    const refusal = { ok: false, error: "prompt must be a string" };
    const refuse = () =>
      t.mutation(internal.inference.finalizeLastPendingImage, { assistantId: chat.assistantId, ...refusal });
    if (place === "before") await refuse();
    await paint(t, chat);
    if (place === "after") await refuse();

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const made = expect.objectContaining({ prompt: "a cooler", ok: true });
    const refused = { kind: "image", contentOffset: 0, ...refusal };
    expect(await cards(t, chat)).toEqual(place === "before" ? [refused, made] : [made, refused]);
  });

  /* A job that is waiting when a version ships runs on the new code with its
     old arguments. Until cards had numbers, a paint carried its prompt. */
  test.each([
    { name: "lands", dies: false, card: { prompt: "a cooler", ok: true, images: [expect.any(String)] } },
    { name: "dies", dies: true, card: { prompt: "a cooler", ok: false } },
  ])("when it was queued before cards had numbers, and $name", async ({ dies, card }) => {
    const t = setup();
    const chat = await reply(t);
    stubImages(async () => picture());
    await t.run(async (ctx) => {
      const waiting = { kind: "image" as const, contentOffset: 0, pending: true };
      const cooler = { ...waiting, prompt: "a cooler" };
      const phases = [cooler, { ...waiting, prompt: "a freezer" }, { ...cooler, callIdx: 1 }];
      await ctx.db.patch(chat.assistantId, { phases });
      const job = await ctx.scheduler.runAfter(0, paintImage, {
        ...chat,
        userId: "bob",
        prompt: "a cooler",
        callIdx: 0,
        streamId: "stream_1",
        billingKey: "bill_0",
      });
      await ctx.scheduler.runAfter(MINUTE, checkPaint, { job });
      if (dies) await ctx.scheduler.cancel(job);
    });

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await cards(t, chat)).toMatchObject([card, { prompt: "a freezer", pending: true }, { callIdx: 1, pending: true }]);
  });

  test("and isn't painted once its reply was started over", async () => {
    const t = setup();
    const chat = await reply(t);
    const fetch = stubImages(async () => picture());
    await paint(t, chat);
    const again = { kind: "image" as const, prompt: "a cooler", callIdx: 0, contentOffset: 0, pending: true };
    await t.run((ctx) => ctx.db.patch(chat.assistantId, { streamId: "stream_2", phases: [again] }));

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetch).not.toHaveBeenCalled();
    expect(await cards(t, chat)).toEqual([again]);
  });

  test("and isn't painted once its reply was stopped", async () => {
    const t = setup();
    const chat = await reply(t);
    const fetch = stubImages(async () => picture());
    await paint(t, chat);
    await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
      threadId: chat.threadId,
      messageId: chat.assistantId,
      streamId: "stream_1",
      content: "Here it is.",
      status: "stopped",
    });

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetch).not.toHaveBeenCalled();
    expect(await cards(t, chat)).toEqual([]);
  });
});

test.each(["", "  \n "])("a picture with nothing to paint is refused before it starts: %j", async (prompt) => {
  const start = vi.fn();
  const { execute } = createGenerateImageTool({ start });
  await expect((async () => execute!({ prompt }, { toolCallId: "call_1", messages: [], context: {} }))()).rejects.toThrow(
    "input.prompt must describe the picture",
  );
  expect(start).not.toHaveBeenCalled();
});

test("a picture whose save keeps colliding is saved a few tries later", async () => {
  const t = setup();
  const chat = await reply(t);
  const fetch = stubImages(async () => picture());
  collisions.left = 4;
  await paint(t, chat);

  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(collisions.left).toBe(0);
  expect(await cards(t, chat)).toMatchObject([{ ok: true, images: [expect.any(String)] }]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

describe("a locked chat keeps nothing readable", () => {
  test("an image that finishes after the lock isn't saved", async () => {
    const t = setup();
    const chat = await reply(t);
    stubImages(async () => {
      await lockChat(t, chat);
      return picture();
    });
    await paint(t, chat);
    // Running every timer while the chat is still locking would run out the picture's time limit.
    await eventually(async () => {
      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      expect(jobs.find(({ name }) => name.includes("paintImage"))?.state.kind).toBe("success");
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // The picture was made and came too late, rather than not at all.
    expect(console.error).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.get(chat.threadId))).toHaveProperty("lock");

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
