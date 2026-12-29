/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* Voice input, chat summaries and chat titles also run on the shared key. Each
   stops at a daily limit per person, so nobody can spend the key's budget for
   everyone. Someone's own key and a paid plan have no limit. */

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
const TITLES_A_DAY = 100;

const HEARD = "the walk-in is warm";
const WRITTEN = "Warm walk-in cooler";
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
    if (url.startsWith("https://api.useautumn.com/")) {
      return Response.json(url.includes("/customers/") ? {
        products: [{ id: paid ? "mini" : "free", status: "active" }],
        features: { usage: { balance: paid ? 1 : 0 } },
      } : { allowed: paid });
    }
    const voice = url.endsWith("/audio/transcriptions");
    if (!voice && !url.endsWith("/chat/completions")) return Response.json({ data: { label: "test" } });
    used.push((new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", ""));
    if (voice) return Response.json({ text: HEARD });
    return Response.json({
      id: "gen-1",
      model: "test/model",
      choices: [{ index: 0, message: { role: "assistant", content: WRITTEN }, finish_reason: "stop" }],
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
  const customerId = options.who ?? "bob";
  const workspace = await t.query(internal.billing.workspace.current, { userId: customerId });
  await t.action(internal.compaction.runCompaction, { threadId, customerId, billingWorkspaceId: workspace?.workspaceId });
  return await status(t, threadId);
}

async function summarizeMany(t: T, times: number) {
  for (let i = 0; i < times; i++) expect(await summarize(t)).toBe("ready");
}

/** Names a new chat from its first message, as sending it does. */
async function nameChat(t: T, who = "bob") {
  const threadId = await chat(t, { who });
  await t.action(internal.inference.generateThreadTitle, { threadId, prompt: "Why is our walk-in cooler warm?" });
  return (await t.run((ctx) => ctx.db.get(threadId)))?.title;
}
const FROM_FIRST_MESSAGE = "Why Is Our Walk-in Cooler";

async function nameMany(t: T, times: number) {
  for (let i = 0; i < times; i++) expect(await nameChat(t)).toBe(WRITTEN);
}

/** A chat long enough to be summarized on its own after its next reply. */
async function longChat(t: T) {
  const threadId = await chat(t, { said: ["walk-in cooler readings ".repeat(20_000)] });
  await t.run((ctx) => ctx.db.patch(threadId, { compactionStatus: "idle" }));
  const workspace = await t.query(internal.billing.workspace.current, { userId: "bob" });
  const afterReply = () =>
    t.mutation(internal.compaction.maybeScheduleCompaction, { threadId, customerId: "bob", billingWorkspaceId: workspace?.workspaceId });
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
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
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
    await t.run((ctx) => seedBillingWorkspace(ctx, "bob"));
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
    await t.run((ctx) => seedBillingWorkspace(ctx, "bob"));
    outside({ paid: true });
    await summarizeMany(t, SUMMARIES_A_DAY);
    const { threadId, afterReply } = await longChat(t);

    expect(await afterReply()).toEqual({ scheduled: true });
    await vi.waitFor(async () => expect(await status(t, threadId)).toBe("ready"), { timeout: 10_000 });
  });
});

describe("chat titles", () => {
  test("stop at the daily limit, and a new chat is named after its first message", async () => {
    const t = setup();
    const used = outside();
    await nameMany(t, TITLES_A_DAY);

    expect(await nameChat(t)).toBe(FROM_FIRST_MESSAGE);
    expect(used).toHaveLength(TITLES_A_DAY);
    expect(await nameChat(t, "ann")).toBe(WRITTEN);

    vi.setSystemTime(NEXT_DAY);
    expect(await nameChat(t)).toBe(WRITTEN);
  });

  test("a chat asked for a new title past the limit keeps the one it has", async () => {
    const t = setup();
    const used = outside();
    await nameMany(t, TITLES_A_DAY);
    const threadId = await chat(t);
    await t.action(internal.inference.regenerateThreadTitle, { threadId, userId: "bob" });

    expect(await t.run((ctx) => ctx.db.get(threadId))).toMatchObject({ title: "Warm cooler", titleStatus: "ready" });
    expect(used).toHaveLength(TITLES_A_DAY);
  });

  test.each([
    ["beside a shared key", SHARED_KEY],
    ["without a shared key", ""],
  ])("a new chat's title runs on the person's own key, %s", async (_name, shared) => {
    vi.stubEnv("OPENROUTER_API_KEY", shared);
    const t = setup();
    const used = outside();
    await addOwnKey(t);
    expect(await nameChat(t)).toBe(WRITTEN);
    expect(used).toEqual([OWN_KEY]);
  });

  test("with billing on, every plan gets titles, and a paid one goes on past the limit", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", AUTUMN_KEY);
    const t = setup();
    await t.run((ctx) => seedBillingWorkspace(ctx, "bob"));
    outside();
    await nameMany(t, TITLES_A_DAY);
    expect(await nameChat(t)).toBe(FROM_FIRST_MESSAGE);

    outside({ paid: true });
    expect(await nameChat(t)).toBe(WRITTEN);
  });
});

test("someone's own key has no limit", async () => {
  const t = setup();
  const used = outside();
  await dictateMany(t, VOICE_A_DAY);
  await summarizeMany(t, SUMMARIES_A_DAY);
  await nameMany(t, TITLES_A_DAY);
  await addOwnKey(t);
  used.length = 0;

  await dictateMany(t, 2);
  await summarizeMany(t, 2);
  await nameMany(t, 2);
  expect(used).toEqual(Array(6).fill(OWN_KEY));
});

test("while the free tier is closed, none of them runs on the shared key", async () => {
  vi.stubEnv("FES_FREE_DAILY_LIMIT", "0");
  const t = setup();
  const used = outside();
  expect((await dictate(t)).heard).toEqual(NO_MORE_VOICE);
  expect(await summarize(t)).toBe("idle");
  expect(await nameChat(t)).toBe(FROM_FIRST_MESSAGE);
  expect(used).toEqual([]);
});
