/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { FREE_TIER_ENV, utcDay } from "../freeTier/policy";
import { freeJobsUsedUp } from "../freeTier/jobs";
import { deliver, userDeleted, WEBHOOK_SECRET } from "../membership/clerkWebhook.fixtures";
import { resolveOpenRouterKey, savedKeyProblem } from "./resolve";
import { as, DIRECT, KEYS, keysOf, providersSay, setup, storedKeys, stubKeyEnv, type T } from "./ownKeys.fixtures";

/* Nothing runs on an OpenAI or Anthropic key yet. Someone who has saved only
   those is treated exactly like someone with no key. */

const SHARED_KEY = "sk-or-" + "test-shared";

beforeAll(() => {
  Object.defineProperty(AbortSignal, "timeout", { configurable: true, value: () => new AbortController().signal });
});
beforeEach(() => {
  stubKeyEnv();
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Alice has an OpenAI and an Anthropic key. Bob has no key at all. */
async function aliceAndBob(): Promise<T> {
  providersSay("valid");
  const t = setup();
  streaming.register(t);
  for (const provider of DIRECT) await keysOf(t, "alice", provider).save();
  return t;
}

/* convex-test has no bare ActionCtx, so route the resolver's calls through it. */
const actionCtx = (t: T) => ({ runQuery: t.query, runMutation: t.mutation }) as unknown as ActionCtx;

describe.each([
  { deployment: "no shared key", shared: "" },
  { deployment: "a shared key", shared: SHARED_KEY },
])("with $deployment", ({ shared }) => {
  beforeEach(() => {
    vi.stubEnv("OPENROUTER_API_KEY", shared);
  });

  /* Chat, images, titles and compaction pick their key with the first, locked
     chats with both. */
  test("the same key is picked for both, and nothing is asked of anyone", async () => {
    const t = await aliceAndBob();
    const sent = providersSay("valid");

    const picked = await resolveOpenRouterKey(actionCtx(t), "alice");
    expect(picked).toEqual(await resolveOpenRouterKey(actionCtx(t), "bob"));
    expect(picked).toEqual(
      shared ? { ok: true, apiKey: shared, source: "deployment" } : { ok: false, problem: "no_key" },
    );
    expect(await savedKeyProblem(actionCtx(t), "alice")).toBeNull();
    expect(sent).toEqual([]);
  });

  test("Settings and the free tier see no key for chat", async () => {
    const t = await aliceAndBob();
    /* With none of the free allowance left, only a key of their own lets a
       background job start. */
    vi.stubEnv(FREE_TIER_ENV.dailyLimit, "0");
    const day = utcDay(Date.now());
    const seenBy = async (who: string) => ({
      key: (await keysOf(t, who, "openrouter").settings())?.key,
      free: await as(t, who).query(api.freeTier.usage.status, { day }),
      jobsStopped: await t.run((ctx) => freeJobsUsedUp(ctx, { userId: who, job: "title" })),
    });

    const alice = await seenBy("alice");
    expect(alice).toEqual(await seenBy("bob"));
    expect(alice).toMatchObject({ key: null, jobsStopped: true });
  });

  test("a reply and a voice clip go as they would with no key", async () => {
    const t = await aliceAndBob();
    vi.useFakeTimers();
    const sent = providersSay("broken");

    for (const who of ["alice", "bob"]) await turn(t, who);
    const calls = sent.map(({ url, headers }) => ({ url, key: headers.authorization }));
    const alice = await replyTo(t, "alice");
    expect(alice).toBe(await replyTo(t, "bob"));
    if (shared) expect(new Set(calls.map((call) => call.key))).toEqual(new Set([`Bearer ${shared}`]));
    else {
      expect(alice).toBe("__MODEL_KEY__:no_key");
      expect(calls).toEqual([]);
    }
    for (const { url } of calls) expect(url).toContain("https://openrouter.ai/");

    vi.useRealTimers();
    expect(await dictate(t, "alice")).toEqual(await dictate(t, "bob"));
    for (const { url } of sent) expect(url).toContain("https://openrouter.ai/");
  });
});

async function turn(t: T, who: string) {
  await as(t, who).mutation(api.messages.sendUserMessage, { content: "Who repairs walk-in coolers?" });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
}

const replyTo = (t: T, who: string) =>
  t.run(async (ctx) => {
    const messages = await ctx.db.query("messages").collect();
    return messages.find((m) => m.userId === who && m.role === "assistant")?.content;
  });

/** Records a clip the way the composer does, and says what came of it. */
async function dictate(t: T, who: string) {
  const person = as(t, who);
  const { pathname, search } = new URL(await person.mutation(api.messages.generateAttachmentUploadUrl, {}));
  const upload = await t.fetch(pathname + search, {
    method: "POST",
    headers: { "Content-Type": "audio/webm" },
    body: "a clip",
  });
  const { storageId } = (await upload.json()) as { storageId: never };
  return await person
    .action(api.transcription.transcribe, { clip: storageId, mimeType: "audio/webm" })
    .then(({ text }) => text, (error: { data?: unknown }) => error.data);
}

describe("when a seat ends or an account is deleted", () => {
  /** A team of two, both with all three keys saved. */
  async function team() {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const t = setup();
    const seats = await t.run(async (ctx) => {
      const now = Date.now();
      const workspaceId = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "ann", createdAt: now, kind: "company" });
      const seat = (userId: string, role: "owner" | "member") =>
        ctx.db.insert("memberships", {
          workspaceId, userId, email: `${userId}@acme.test`, role, status: "active" as const, createdAt: now, updatedAt: now,
        });
      return { ann: await seat("ann", "owner"), bob: await seat("bob", "member") };
    });
    providersSay("valid");
    for (const provider of Object.keys(KEYS) as (keyof typeof KEYS)[]) {
      await keysOf(t, "bob", provider).save();
    }
    return { t, seats };
  }

  const held = async (t: T) => (await storedKeys(t)).map((row) => row.provider).sort();
  const ALL = ["anthropic", "openai", "openrouter"];

  /* What happens to the OpenRouter key today, so the new ones get the same. */
  test("removing a member keeps all their keys, as it keeps the OpenRouter one", async () => {
    const { t, seats } = await team();
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob });
    expect(await held(t)).toEqual(ALL);
  });

  test("so does deleting their account", async () => {
    const { t } = await team();
    expect((await deliver(t, userDeleted("bob", Date.now()), { id: "msg_1" })).status).toBe(200);
    expect(await held(t)).toEqual(ALL);
  });
});
