/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* Voice input and chat summaries also run on the shared key. Each stops at a
   daily limit per person, so nobody can spend the key's budget for everyone.
   Someone's own key and a paid plan have no limit. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
// Fakes, split so the secret scan doesn't read them as real keys.
const SHARED_KEY = "sk-or-" + "test-shared";
const OWN_KEY = "sk-or-" + "test-bob-0001";
const AUTUMN_KEY = "am_sk_test_" + "local";

const NOON = Date.UTC(2026, 11, 23, 12);
const NEXT_DAY = Date.UTC(2026, 11, 24);
const VOICE_A_DAY = 100;
const SUMMARIES_A_DAY = 10;

const HEARD = "the walk-in is warm";
const NO_MORE_VOICE = {
  code: "MODEL_KEY",
  message:
    "You've reached today's limit for voice input. Add your own OpenRouter key in Settings > Models, or try again tomorrow.",
};

type T = ReturnType<typeof setup>;
function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}

const as = (t: T, who: string) =>
  t.withIdentity({ subject: who, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${who}` });

/** Answers every outside request. Gives back the key each model request used. */
function outside({ paid = false } = {}) {
  const used: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.useautumn.com/")) return Response.json({ allowed: paid });
    const voice = url.endsWith("/audio/transcriptions");
    if (!voice && !url.endsWith("/chat/completions")) return Response.json({ data: { label: "test" } });
    used.push((new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", ""));
    if (voice) return Response.json({ text: HEARD });
    return Response.json({
      id: "gen-1",
      model: "test/model",
      choices: [{ index: 0, message: { role: "assistant", content: "A summary." }, finish_reason: "stop" }],
    });
  });
  return used;
}

/** Records a clip the way the composer does. Gives back the words, or what
 *  the composer is told instead, and whether the clip is still stored. */
async function dictate(t: T, { who = "bob", clip = "a clip" } = {}) {
  const { pathname, search } = new URL(
    await as(t, who).mutation(api.messages.generateAttachmentUploadUrl, {}),
  );
  const upload = await t.fetch(pathname + search, {
    method: "POST",
    headers: { "Content-Type": "audio/webm" },
    body: clip,
  });
  const { storageId } = (await upload.json()) as { storageId: Id<"_storage"> };
  const heard = await as(t, who)
    .action(api.transcription.transcribe, { clip: storageId, mimeType: "audio/webm" })
    .then(({ text }) => text, (error: { data?: unknown }) => error.data);
  const kept = await t.run(async (ctx) => (await ctx.db.system.get(storageId)) !== null);
  return { heard, kept };
}

async function dictateMany(t: T, times: number) {
  for (let i = 0; i < times; i++) expect((await dictate(t)).heard).toBe(HEARD);
}

async function chat(t: T, { who = "bob", said = ["Why is our walk-in cooler warm?"] } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: who,
      title: "Warm cooler",
      compactionStatus: "compacting",
      createdAt: now,
      updatedAt: now,
    });
    for (const content of said) {
      await ctx.db.insert("messages", { threadId, userId: who, role: "user", content, createdAt: now, updatedAt: now });
    }
    return threadId;
  });
}

const status = async (t: T, threadId: Id<"threads">) =>
  (await t.run((ctx) => ctx.db.get(threadId)))?.compactionStatus;

/** Summarizes a new chat. "ready" when it has its summary, "idle" when it
 *  was given back without one. */
async function summarize(t: T, options: Parameters<typeof chat>[1] = {}) {
  const threadId = await chat(t, options);
  await t.action(internal.compaction.runCompaction, { threadId, customerId: options.who ?? "bob" });
  return await status(t, threadId);
}

async function summarizeMany(t: T, times: number) {
  for (let i = 0; i < times; i++) expect(await summarize(t)).toBe("ready");
}

/** A chat long enough to be summarized on its own after its next reply. */
async function longChat(t: T) {
  const threadId = await chat(t, { said: ["walk-in cooler readings ".repeat(20_000)] });
  await t.run((ctx) => ctx.db.patch(threadId, { compactionStatus: "idle" }));
  const afterReply = () =>
    t.mutation(internal.compaction.maybeScheduleCompaction, { threadId, customerId: "bob" });
  return { threadId, afterReply };
}

const addOwnKey = (t: T) =>
  as(t, "bob").action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: OWN_KEY });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("voice input", () => {
  test("stops at the daily limit and works again the next day", async () => {
    const t = setup();
    const used = outside();
    await dictateMany(t, VOICE_A_DAY - 1);
    // Nothing was heard, so nothing is counted.
    expect((await dictate(t, { clip: "" })).heard).toContain("came through empty");
    await dictateMany(t, 1);

    expect(await dictate(t)).toEqual({ heard: NO_MORE_VOICE, kept: false });
    expect(used).toHaveLength(VOICE_A_DAY);
    expect((await dictate(t, { who: "ann" })).heard).toBe(HEARD);

    vi.setSystemTime(NEXT_DAY);
    expect((await dictate(t)).heard).toBe(HEARD);
  });

  test("with billing on, only the free plan has a limit", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", AUTUMN_KEY);
    const t = setup();
    outside();
    await dictateMany(t, VOICE_A_DAY);
    expect((await dictate(t)).heard).toEqual(NO_MORE_VOICE);

    outside({ paid: true });
    expect((await dictate(t)).heard).toBe(HEARD);
  });
});

describe("chat summaries", () => {
  test("stop at the daily limit and work again the next day", async () => {
    const t = setup();
    const used = outside();
    await summarizeMany(t, SUMMARIES_A_DAY - 1);
    // Nothing to summarize, so nothing is counted.
    expect(await summarize(t, { said: [] })).toBe("idle");
    await summarizeMany(t, 1);

    expect(await summarize(t)).toBe("idle");
    expect(used).toHaveLength(SUMMARIES_A_DAY);
    expect(await summarize(t, { who: "ann" })).toBe("ready");

    vi.setSystemTime(NEXT_DAY);
    expect(await summarize(t)).toBe("ready");
  });

  test("Compact says when it works again, and leaves the chat alone", async () => {
    const t = setup();
    outside();
    await summarizeMany(t, SUMMARIES_A_DAY);
    const threadId = await chat(t);
    await t.run((ctx) => ctx.db.patch(threadId, { compactionStatus: "idle" }));

    await expect(as(t, "bob").action(api.compaction.compactThread, { threadId })).rejects.toMatchObject({
      data: { code: "COMPACT_LIMIT", message: "You can compact more chats tomorrow." },
    });
    expect(await status(t, threadId)).toBe("idle");
  });

  test("a long chat past the limit isn't marked as compacting, so Send keeps working", async () => {
    const t = setup();
    outside();
    await summarizeMany(t, SUMMARIES_A_DAY);
    const { threadId, afterReply } = await longChat(t);

    expect(await afterReply()).toEqual({ scheduled: false });
    expect(await status(t, threadId)).toBe("idle");

    await addOwnKey(t);
    expect(await afterReply()).toEqual({ scheduled: true });
    await vi.waitFor(async () => expect(await status(t, threadId)).toBe("ready"), { timeout: 10_000 });
  });

  test("with billing on, a paid plan goes on past the limit", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", AUTUMN_KEY);
    const t = setup();
    outside({ paid: true });
    await summarizeMany(t, SUMMARIES_A_DAY);
    const { threadId, afterReply } = await longChat(t);

    expect(await afterReply()).toEqual({ scheduled: true });
    await vi.waitFor(async () => expect(await status(t, threadId)).toBe("ready"), { timeout: 10_000 });
  });
});

test("someone's own key has no limit", async () => {
  const t = setup();
  const used = outside();
  await dictateMany(t, VOICE_A_DAY);
  await summarizeMany(t, SUMMARIES_A_DAY);
  await addOwnKey(t);
  used.length = 0;

  await dictateMany(t, 2);
  await summarizeMany(t, 2);
  expect(used).toEqual([OWN_KEY, OWN_KEY, OWN_KEY, OWN_KEY]);
});

test("while the free tier is closed, neither runs on the shared key", async () => {
  vi.stubEnv("FES_FREE_DAILY_LIMIT", "0");
  const t = setup();
  const used = outside();
  expect((await dictate(t)).heard).toEqual(NO_MORE_VOICE);
  expect(await summarize(t)).toBe("idle");
  expect(used).toEqual([]);
});
