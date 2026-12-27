/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { MAX_MESSAGE_BYTES, MESSAGE_TOO_LONG_ERROR } from "../messageLimits";
import {
  LOCKED_IMAGES_ONLY_MESSAGE,
  LOCKED_REQUEST_TOO_LARGE_MESSAGE,
  MAX_INLINE_IMAGE_BYTES,
  jsonShapeProblem,
  MAX_INLINE_IMAGES_TOTAL_BYTES,
  MAX_LOCKED_REQUEST_BYTES,
  MAX_LOCKED_REQUEST_CONTAINERS,
  MAX_LOCKED_REQUEST_DEPTH,
  MAX_LOCKED_REQUEST_VALUES,
} from "../uploads/limits";
import { EDIT_TOO_LONG_ERROR } from "../messageLimits";
import { encryptSecret } from "../inference/crypto";
import { MODEL_IDS } from "../inference/billing";
import schema from "../schema";
import { ACCESS_ENDED_NOTICE } from "./guard";
import { LOCKED_EMPTY_PROMPT_MESSAGE } from "../lockedInference";

/* Locked-thread turns (/locked-stream, convex/lockedInference.ts) re-check
   access for the life of the turn, not only at entry. A fake OpenRouter
   changes the world while the first model step is in flight (the seat is
   removed, or the thread loses its lock). The turn must stop at the step
   boundary: no "done" line, an access notice instead, the row settled with
   that notice, and no second provider request. A seat that stays finishes
   normally. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
// Fake, split so the secret scan doesn't read it as a real key.
const USER_KEY = "sk-or-" + "test-user-key";

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

function randomKeyB64() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
}

async function seed(t: T, { legacyRow = false }: { legacyRow?: boolean } = {}) {
  const keyCipher = await encryptSecret(USER_KEY, "modelKeys");
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme Kitchens",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("userModelKeys", {
      userId: "bob",
      provider: "openrouter",
      keyCipher,
      last4: "-key",
      status: "valid",
      createdAt: now,
    });
    await ctx.db.insert("zeroRetentionModels", {
      slugs: [MODEL_IDS.Fast],
      updatedAt: now,
    });
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Locked chat",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
      lock: {
        version: 1,
        salt: "c2FsdA",
        iterations: 1,
        passwordWrapped: "aXY.d3JhcA",
        recoveryWrapped: "aXY.d3JhcA",
      },
      lockedTitle: "wlk1.aXY.c2VhbGVk",
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      status: "streaming",
      phases: [],
      model: "Fast",
      thinking: false,
      search: false,
      heartbeatAt: now,
      ...(legacyRow ? {} : { lockedAttemptId: "attempt-1" }),
    });
    return { seat, threadId, assistantId };
  });
}

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: MODEL_IDS.Fast };

function textStep(text: string): Response {
  const chunks = [
    { ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    {
      ...chunkBase,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Fake provider: runs `during` while the first step is in flight. */
function fakeOpenRouter(during: () => Promise<void>) {
  const chatRequests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === CHAT_COMPLETIONS) {
        chatRequests.push(url);
        if (chatRequests.length === 1) await during();
        return textStep("Sealed soon.");
      }
      return new Response("not expected", { status: 400 });
    }),
  );
  return chatRequests;
}

async function runLockedTurn(
  t: T,
  ids: { threadId: Id<"threads">; assistantId: Id<"messages"> },
  /** null: an older tab that sends no attempt id. */
  attemptId: string | null = "attempt-1",
) {
  const res = await t.withIdentity(BOB).fetch("/locked-stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId: ids.threadId,
      assistantId: ids.assistantId,
      model: "Fast",
      thinking: false,
      messages: [{ role: "user", content: "check the walk-in" }],
      ...(attemptId !== null ? { attemptId } : {}),
    }),
  });
  const text = await res.text();
  // The handler's books (billing, cost stamp) settle after the body closes.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const events = text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { t: string; message?: string; v?: string });
  const row = await t.run((ctx) => ctx.db.get(ids.assistantId));
  return { status: res.status, events, row };
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", randomKeyB64());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("locked turn access, for the life of the turn", () => {
  test("a seat that stays: the reply finishes with done", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const { status, events } = await runLockedTurn(t, ids);
    expect(status).toBe(200);
    expect(events.map((event) => event.t)).toEqual(["delta", "done"]);
    expect(requests).toHaveLength(1);
  }, 60_000);

  test("seat removed mid-turn: stream ends with the access notice, row settled", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {
      await t.run((ctx) => ctx.db.patch(ids.seat, { status: "removed", updatedAt: Date.now() }));
    });
    const { status, events, row } = await runLockedTurn(t, ids);
    expect(status).toBe(200);
    expect(events.some((event) => event.t === "done")).toBe(false);
    expect(events.at(-1)).toEqual({ t: "error", message: ACCESS_ENDED_NOTICE });
    expect(row?.status).toBe("error");
    expect(row?.content).toBe(ACCESS_ENDED_NOTICE);
    expect(row?.heartbeatAt).toBeUndefined();
    expect(requests).toHaveLength(1);
  }, 60_000);

  test("thread unlocked mid-turn: same stop, nothing more sent, nothing written in the clear", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {
      await t.run((ctx) => ctx.db.patch(ids.threadId, { lock: undefined }));
    });
    const { events, row } = await runLockedTurn(t, ids);
    expect(events.some((event) => event.t === "done")).toBe(false);
    expect(events.at(-1)).toEqual({ t: "error", message: ACCESS_ENDED_NOTICE });
    expect(requests).toHaveLength(1);
    // failTurn writes only into a chat that is still locked.
    expect(row?.content).toBe("");
    expect(row?.status).toBe("streaming");
  }, 60_000);
});

describe("a late producer never overwrites a settled reply", () => {
  test("stop (reply saved), then unlock, then the producer's denial: saved text stays", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {
      await t.run(async (ctx) => {
        // The tab stops and seals what it has (finishLockedTurn)...
        await ctx.db.patch(ids.assistantId, {
          status: "stopped",
          content: "wlk1.saved.reply",
          sealed: true,
          heartbeatAt: undefined,
          updatedAt: Date.now() + 5,
        });
        // ...then the user removes the lock, and loses the seat too.
        await ctx.db.patch(ids.threadId, { lock: undefined });
        await ctx.db.patch(ids.seat, { status: "removed", updatedAt: Date.now() });
      });
    });
    const { events, row } = await runLockedTurn(t, ids);
    expect(row?.status).toBe("stopped");
    expect(row?.content).toBe("wlk1.saved.reply");
    expect(row?.sealed).toBe(true);
    expect(events.some((event) => event.t === "done")).toBe(false);
    expect(events.some((event) => event.message === ACCESS_ENDED_NOTICE)).toBe(false);
    // An explicit end, so a tab still reading writes nothing.
    expect(events.at(-1)).toEqual({ t: "settled" });
    expect(requests).toHaveLength(1);
  }, 60_000);

  test("a retry replaced the attempt: the old producer stops and writes nothing", async () => {
    const t = setup();
    const ids = await seed(t);
    fakeOpenRouter(async () => {
      await t.run(async (ctx) => {
        // resetLockedTurn from another tab: same row, live again, a new
        // attempt id (updatedAt untouched: it is not the attempt id).
        await ctx.db.patch(ids.assistantId, { status: "streaming", content: "", lockedAttemptId: "attempt-2" });
        await ctx.db.patch(ids.seat, { status: "removed", updatedAt: Date.now() });
      });
    });
    const { events, row } = await runLockedTurn(t, ids);
    expect(row?.status).toBe("streaming");
    expect(row?.content).toBe("");
    expect(row?.lockedAttemptId).toBe("attempt-2");
    expect(events.some((event) => event.t === "done")).toBe(false);
    expect(events.at(-1)).toEqual({ t: "settled" });
  }, 60_000);

  test("a stale tab asking to run an old attempt gets settled and nothing is sent", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const { status, events, row } = await runLockedTurn(t, ids, "attempt-0");
    expect(status).toBe(409);
    expect(events).toEqual([{ t: "settled" }]);
    expect(requests).toHaveLength(0);
    expect(row?.status).toBe("streaming");
  }, 60_000);

  test("an older tab without an id on a row with one: reload error, nothing runs or is written", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const { status, events, row } = await runLockedTurn(t, ids, null);
    expect(status).toBe(409);
    expect(events).toHaveLength(1);
    expect(events[0]?.t).toBe("error");
    expect(events[0]?.message).toMatch(/reload/i);
    expect(requests).toHaveLength(0);
    expect(row?.status).toBe("streaming");
    expect(row?.content).toBe("");
  }, 60_000);

  test("after an older tab's refused reset, the newer tab's stream runs to done", async () => {
    const t = setup();
    const ids = await seed(t);
    await expect(
      t.withIdentity(BOB).mutation(api.lockedThreads.resetLockedTurn, {
        threadId: ids.threadId,
        assistantId: ids.assistantId,
      }),
    ).rejects.toThrow(/reload/i);
    const requests = fakeOpenRouter(async () => {});
    const { status, events } = await runLockedTurn(t, ids, "attempt-1");
    expect(status).toBe(200);
    expect(events.map((event) => event.t)).toEqual(["delta", "done"]);
    expect(requests).toHaveLength(1);
  }, 60_000);

  test("an older tab's own first turn (legacy row, no id) still runs to done", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    const requests = fakeOpenRouter(async () => {});
    const { status, events } = await runLockedTurn(t, ids, null);
    expect(status).toBe(200);
    expect(events.map((event) => event.t)).toEqual(["delta", "done"]);
    expect(requests).toHaveLength(1);
  }, 60_000);

  test("a row from before attempt ids: ended access writes nothing (fail closed)", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    fakeOpenRouter(async () => {
      await t.run((ctx) => ctx.db.patch(ids.seat, { status: "removed", updatedAt: Date.now() }));
    });
    const { events, row } = await runLockedTurn(t, ids, null);
    expect(events.at(-1)).toEqual({ t: "error", message: ACCESS_ENDED_NOTICE });
    expect(row?.status).toBe("streaming");
    expect(row?.content).toBe("");
  }, 60_000);
});

describe("the tab's own seal checks the attempt", () => {
  const finish = (
    t: T,
    ids: { threadId: Id<"threads">; assistantId: Id<"messages"> },
    attemptId?: string,
  ) =>
    t.withIdentity(BOB).mutation(api.lockedThreads.finishLockedTurn, {
      threadId: ids.threadId,
      assistantId: ids.assistantId,
      content: "wlk1.aXY.c3RhbGU",
      status: "complete",
      ...(attemptId !== undefined ? { attemptId } : {}),
    });

  test("the current attempt writes", async () => {
    const t = setup();
    const ids = await seed(t);
    expect(await finish(t, ids, "attempt-1")).toMatchObject({ written: true });
    expect((await t.run((ctx) => ctx.db.get(ids.assistantId)))?.content).toBe("wlk1.aXY.c3RhbGU");
  });

  test("a stale attempt writes nothing over a retry", async () => {
    const t = setup();
    const ids = await seed(t);
    await t.run((ctx) => ctx.db.patch(ids.assistantId, { lockedAttemptId: "attempt-2" }));
    expect(await finish(t, ids, "attempt-1")).toEqual({ written: false });
    const row = await t.run((ctx) => ctx.db.get(ids.assistantId));
    expect(row?.content).toBe("");
    expect(row?.status).toBe("streaming");
  });

  test("a matching id cannot rewrite a reply that already settled", async () => {
    const t = setup();
    const ids = await seed(t);
    await t.run((ctx) =>
      ctx.db.patch(ids.assistantId, { status: "error", content: "Reaped by the watchdog." }),
    );
    expect(await finish(t, ids, "attempt-1")).toEqual({ written: false });
    expect((await t.run((ctx) => ctx.db.get(ids.assistantId)))?.content).toBe(
      "Reaped by the watchdog.",
    );
  });

  test("a row with an attempt id refuses a finish without one (old stale tab)", async () => {
    const t = setup();
    const ids = await seed(t);
    expect(await finish(t, ids)).toEqual({ written: false });
    const row = await t.run((ctx) => ctx.db.get(ids.assistantId));
    expect(row?.status).toBe("streaming");
    expect(row?.content).toBe("");
  });

  test("a legacy row refuses a finish that names an id", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    expect(await finish(t, ids, "attempt-1")).toEqual({ written: false });
  });

  test("an older tab (no attempt id) on a legacy row writes only while the reply is still writing", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    expect(await finish(t, ids)).toMatchObject({ written: true });
    await t.run((ctx) =>
      ctx.db.patch(ids.assistantId, { status: "stopped", content: "wlk1.saved.reply" }),
    );
    expect(await finish(t, ids)).toEqual({ written: false });
    expect((await t.run((ctx) => ctx.db.get(ids.assistantId)))?.content).toBe("wlk1.saved.reply");
  });

  test("send and reset mint a fresh attempt id each time", async () => {
    const t = setup();
    const ids = await seed(t);
    const asBob = t.withIdentity(BOB);
    const sent = await asBob.mutation(api.lockedThreads.sendLockedMessage, {
      threadId: ids.threadId,
      content: "wlk1.aXY.cHJvbXB0",
      model: "Fast",
      thinking: false,
      attempts: true,
    });
    // Each write returns the revision it moved to; the tab carries that on.
    const first = await asBob.mutation(api.lockedThreads.resetLockedTurn, {
      threadId: ids.threadId,
      assistantId: sent.assistantId,
      attempts: true,
      transcriptRevision: sent.revision.after,
    });
    const second = await asBob.mutation(api.lockedThreads.resetLockedTurn, {
      threadId: ids.threadId,
      assistantId: sent.assistantId,
      attempts: true,
      transcriptRevision: first.revision.after,
    });
    expect(second.revision).toEqual({
      before: sent.revision.after + 1,
      after: sent.revision.after + 2,
    });
    expect(new Set([sent.attemptId, first.attemptId, second.attemptId]).size).toBe(3);
    const row = await t.run((ctx) => ctx.db.get(sent.assistantId));
    expect(row?.lockedAttemptId).toBe(second.attemptId);
  });

  test("an older tab's send makes a legacy row (no id), and its reset of one stays legacy", async () => {
    const t = setup();
    const ids = await seed(t);
    const asBob = t.withIdentity(BOB);
    const sent = await asBob.mutation(api.lockedThreads.sendLockedMessage, {
      threadId: ids.threadId,
      content: "wlk1.aXY.cHJvbXB0",
      model: "Fast",
      thinking: false,
    });
    expect(sent.attemptId).toBeUndefined();
    await t.run((ctx) => ctx.db.patch(sent.assistantId, { status: "complete", content: "old" }));
    const reset = await asBob.mutation(api.lockedThreads.resetLockedTurn, {
      threadId: ids.threadId,
      assistantId: sent.assistantId,
    });
    expect(reset.attemptId).toBeUndefined();
    const row = await t.run((ctx) => ctx.db.get(sent.assistantId));
    expect(row?.lockedAttemptId).toBeUndefined();
    expect(row?.status).toBe("streaming");
    expect(row?.content).toBe("");
    // And that tab's own id-less seal lands on it.
    expect(
      await finish(t, { ...ids, assistantId: sent.assistantId }),
    ).toMatchObject({ written: true });
  });

  type Ids = { threadId: Id<"threads">; assistantId: Id<"messages"> };
  const addPrompt = (t: T, ids: Ids) =>
    t.run(async (ctx) => {
      const reply = await ctx.db.get(ids.assistantId);
      const at = (reply?.createdAt ?? Date.now()) - 1;
      return await ctx.db.insert("messages", {
        threadId: ids.threadId,
        userId: "bob",
        role: "user",
        content: "wlk1.aXY.b2xk",
        sealed: true,
        createdAt: at,
        updatedAt: at,
      });
    });
  const settleReply = (t: T, ids: Ids) =>
    t.run((ctx) =>
      ctx.db.patch(ids.assistantId, { status: "complete", content: "wlk1.aXY.b2xkLXJlcGx5" }),
    );
  const rows = (t: T, promptId: Id<"messages">, ids: Ids) =>
    t.run(async (ctx) => [await ctx.db.get(promptId), await ctx.db.get(ids.assistantId)]);
  const revisionOf = async (t: T, ids: Ids) =>
    (await t.run((ctx) => ctx.db.get(ids.threadId)))?.transcriptRevision ?? 0;
  type Seen = {
    transcriptRevision?: number;
    replyId?: Id<"messages"> | null;
    promptUpdatedAt?: number;
    replyUpdatedAt?: number;
  };
  /** What a tab sees right now (what its editor snapshots on opening). */
  const snapshotSeen = async (t: T, ids: Ids, promptId: Id<"messages">): Promise<Seen> => {
    const [prompt, reply] = await rows(t, promptId, ids);
    return {
      transcriptRevision: await revisionOf(t, ids),
      replyId: ids.assistantId,
      promptUpdatedAt: prompt?.updatedAt,
      replyUpdatedAt: reply?.updatedAt,
    };
  };
  /** A current tab's edit, naming what it saw (read fresh unless given;
   *  a key set to undefined in `seen` is left out). */
  const edit = async (t: T, ids: Ids, promptId: Id<"messages">, seen: Seen = {}) => {
    const fresh = await snapshotSeen(t, ids, promptId);
    const pick = <K extends keyof Seen>(key: K) => (key in seen ? seen[key] : fresh[key]);
    return await t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
      threadId: ids.threadId,
      messageId: promptId,
      content: "wlk1.aXY.ZWRpdGVk",
      attempts: true,
      transcriptRevision: pick("transcriptRevision"),
      replyId: pick("replyId"),
      promptUpdatedAt: pick("promptUpdatedAt"),
      replyUpdatedAt: pick("replyUpdatedAt"),
    });
  };
  /** An older tab's edit: no attempt flag, no idea what it saw. */
  const oldEdit = (t: T, ids: Ids, promptId: Id<"messages">) =>
    t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
      threadId: ids.threadId,
      messageId: promptId,
      content: "wlk1.aXY.ZWRpdGVk",
    });
  /** A retry; a current tab (attempts) names the transcript revision it
   *  saw (read fresh unless given). */
  const reset = async (t: T, ids: Ids, attempts?: boolean, transcriptRevision?: number) =>
    t.withIdentity(BOB).mutation(api.lockedThreads.resetLockedTurn, {
      threadId: ids.threadId,
      assistantId: ids.assistantId,
      ...(attempts !== undefined ? { attempts } : {}),
      ...(attempts
        ? { transcriptRevision: transcriptRevision ?? (await revisionOf(t, ids)) }
        : {}),
    });

  for (const legacyRow of [false, true]) {
    test(`an older tab's edit is always refused, reload, nothing written (${legacyRow ? "legacy" : "attempt id"} reply)`, async () => {
      const t = setup();
      const ids = await seed(t, { legacyRow });
      const promptId = await addPrompt(t, ids);
      await settleReply(t, ids);
      const before = await rows(t, promptId, ids);
      await expect(oldEdit(t, ids, promptId)).rejects.toThrow(/out of date.*reload/i);
      expect(await rows(t, promptId, ids)).toEqual(before);
    });
  }

  test("a current tab's edit saves the prompt and reopens the reply it saw under a new attempt, in one step", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const reopened = await edit(t, ids, promptId);
    expect(reopened?.assistantId).toBe(ids.assistantId);
    expect(reopened?.attemptId).toEqual(expect.any(String));
    expect(reopened?.attemptId).not.toBe("attempt-1");
    const [prompt, reply] = await rows(t, promptId, ids);
    expect(prompt?.content).toBe("wlk1.aXY.ZWRpdGVk");
    expect(reply?.status).toBe("streaming");
    expect(reply?.content).toBe("");
    expect(reply?.lockedAttemptId).toBe(reopened?.attemptId);
    expect(await finish(t, ids, "attempt-1")).toEqual({ written: false });
    expect(await finish(t, ids, reopened?.attemptId ?? undefined)).toMatchObject({ written: true });
  });

  test("a current tab's edit over a legacy reply it saw works too", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const reopened = await edit(t, ids, promptId);
    expect(reopened?.attemptId).toEqual(expect.any(String));
  });

  test("an edit that saw no reply, with none on the server, just saves the prompt", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await t.run(async (ctx) => {
      const reply = await ctx.db.get(ids.assistantId);
      const at = (reply?.createdAt ?? 0) + 1;
      return await ctx.db.insert("messages", {
        threadId: ids.threadId,
        userId: "bob",
        role: "user",
        content: "wlk1.aXY.bGFzdA",
        sealed: true,
        createdAt: at,
        updatedAt: at,
      });
    });
    expect(await edit(t, ids, promptId, { replyId: null })).toMatchObject({
      assistantId: null,
      attemptId: null,
    });
    expect((await t.run((ctx) => ctx.db.get(promptId)))?.content).toBe("wlk1.aXY.ZWRpdGVk");
    expect((await t.run((ctx) => ctx.db.get(ids.assistantId)))?.lockedAttemptId).toBe("attempt-1");
  });

  test("a reply the tab never saw is never cleared: chat changed, nothing written", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const before = await rows(t, promptId, ids);
    // The tab saw the prompt with no reply after it (another tab's reply
    // arrived since).
    await expect(edit(t, ids, promptId, { replyId: null })).rejects.toThrow(/changed in another tab/i);
    expect(await rows(t, promptId, ids)).toEqual(before);
  });

  test("a different reply than the one the tab saw: chat changed, nothing written", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const otherReply = await t.run((ctx) =>
      ctx.db.insert("messages", {
        threadId: ids.threadId,
        userId: "bob",
        role: "assistant",
        content: "wlk1.aXY.b3RoZXI",
        sealed: true,
        createdAt: Date.now() + 5,
        updatedAt: Date.now() + 5,
        status: "complete",
      }),
    );
    const before = await rows(t, promptId, ids);
    await expect(edit(t, ids, promptId, { replyId: otherReply })).rejects.toThrow(/changed in another tab/i);
    expect(await rows(t, promptId, ids)).toEqual(before);
  });

  test("the reply was regenerated since the tab saw it: chat changed, nothing written", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const seen = await snapshotSeen(t, ids, promptId);
    // Another tab retries it.
    await reset(t, ids, true);
    const before = await rows(t, promptId, ids);
    await expect(edit(t, ids, promptId, seen)).rejects.toThrow(/changed in another tab/i);
    expect(await rows(t, promptId, ids)).toEqual(before);
  });

  test("the prompt was edited elsewhere since the tab saw it: chat changed, nothing written", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const [seenPrompt] = await rows(t, promptId, ids);
    await t.run((ctx) =>
      ctx.db.patch(promptId, { content: "wlk1.aXY.ZWxzZXdoZXJl", updatedAt: (seenPrompt?.updatedAt ?? 0) + 7 }),
    );
    const before = await rows(t, promptId, ids);
    await expect(
      edit(t, ids, promptId, { promptUpdatedAt: seenPrompt?.updatedAt }),
    ).rejects.toThrow(/changed in another tab/i);
    expect(await rows(t, promptId, ids)).toEqual(before);
  });

  test("a stale retry after another tab edited the prompt is refused: reload, nothing written", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const seenRevision = await revisionOf(t, ids);
    // Another tab edits the prompt (and reopens the reply under its own
    // attempt); this tab still shows the old prompt and its reply.
    await edit(t, ids, promptId);
    const before = await rows(t, promptId, ids);
    await expect(reset(t, ids, true, seenRevision)).rejects.toThrow(
      /changed in another tab\. Reload to continue/,
    );
    expect(await rows(t, promptId, ids)).toEqual(before);
  });

  test("a stale retry after a write elsewhere in the transcript (a newer send) is refused", async () => {
    const t = setup();
    const ids = await seed(t);
    await settleReply(t, ids);
    const seenRevision = await revisionOf(t, ids);
    await t.withIdentity(BOB).mutation(api.lockedThreads.sendLockedMessage, {
      threadId: ids.threadId,
      content: "wlk1.aXY.bmV3ZXI",
      model: "Fast",
      thinking: false,
      attempts: true,
    });
    const before = await t.run((ctx) => ctx.db.get(ids.assistantId));
    await expect(reset(t, ids, true, seenRevision)).rejects.toThrow(/changed in another tab/);
    expect(await t.run((ctx) => ctx.db.get(ids.assistantId))).toEqual(before);
  });

  test("a retry naming the current revision goes ahead", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const result = await reset(t, ids, true);
    expect(result.attemptId).toEqual(expect.any(String));
    const [, reply] = await rows(t, promptId, ids);
    expect(reply?.lockedAttemptId).toBe(result.attemptId);
    expect(reply?.content).toBe("");
  });

  test("a tab's own finish hands back the new revision, so its next retry goes ahead", async () => {
    const t = setup();
    const ids = await seed(t);
    const seenBefore = await revisionOf(t, ids);
    const finished = await finish(t, ids, "attempt-1");
    expect(finished).toEqual({
      written: true,
      revision: { before: seenBefore, after: seenBefore + 1 },
    });
    const retried = await reset(t, ids, true, finished.revision!.after);
    expect(retried.revision.after).toBe(seenBefore + 2);
    // The revision from before its own finish is stale now.
    await expect(reset(t, ids, true, seenBefore)).rejects.toThrow(/changed in another tab/);
  });

  test("Stop before the first word: the empty reply gets a new version and revision, and the next edit goes ahead", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    const before = await snapshotSeen(t, ids, promptId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The tab stops the turn before any text: an empty, stopped reply.
    const stopped = await t.withIdentity(BOB).mutation(api.lockedThreads.finishLockedTurn, {
      threadId: ids.threadId,
      assistantId: ids.assistantId,
      attemptId: "attempt-1",
      content: "",
      status: "stopped",
    });
    expect(stopped).toMatchObject({ written: true });
    const [, reply] = await rows(t, promptId, ids);
    expect(reply?.status).toBe("stopped");
    expect(reply?.content).toBe("");
    expect(reply?.updatedAt).toBeGreaterThan(before.replyUpdatedAt ?? 0);
    expect(await revisionOf(t, ids)).toBe((before.transcriptRevision ?? 0) + 1);
    // What the tab showed before the stop is stale now...
    await expect(edit(t, ids, promptId, before)).rejects.toThrow(/changed in another tab/);
    // ...and the snapshot carrying the stopped row edits fine.
    const after = await edit(t, ids, promptId);
    expect(after.assistantId).toBe(ids.assistantId);
  });

  test("stale editor: opened, another tab edits the prompt, then submit is refused and nothing is overwritten", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    // Editor A opens: it snapshots what it sees.
    const openedWith = await snapshotSeen(t, ids, promptId);
    // Tab B edits the same prompt.
    await t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
      threadId: ids.threadId,
      messageId: promptId,
      content: "wlk1.aXY.Qi1lZGl0",
      attempts: true,
      ...(await snapshotSeen(t, ids, promptId)),
    });
    const afterB = await rows(t, promptId, ids);
    expect(afterB[0]?.content).toBe("wlk1.aXY.Qi1lZGl0");
    // A submits with what it saw when it opened: refused, B's edit stays.
    await expect(edit(t, ids, promptId, openedWith)).rejects.toThrow(
      /changed in another tab\. Reload to continue/,
    );
    expect(await rows(t, promptId, ids)).toEqual(afterB);
  });

  test("an edit with a reply after it must name that reply's version", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const before = await rows(t, promptId, ids);
    await expect(edit(t, ids, promptId, { replyUpdatedAt: undefined })).rejects.toThrow(
      /changed in another tab/,
    );
    expect(await rows(t, promptId, ids)).toEqual(before);
  });

  test("a rollback in another tab moves the revision: a stale retry is refused", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    // A later turn, then the other tab rolls back to the first reply.
    await t.withIdentity(BOB).mutation(api.lockedThreads.sendLockedMessage, {
      threadId: ids.threadId,
      content: "wlk1.aXY.bGF0ZXI",
      model: "Fast",
      thinking: false,
      attempts: true,
    });
    const seenRevision = await revisionOf(t, ids);
    const rolled = await t.withIdentity(BOB).mutation(api.threads.rollbackToMessage, {
      threadId: ids.threadId,
      messageId: ids.assistantId,
    });
    expect(rolled.revision).toEqual({ before: seenRevision, after: seenRevision + 1 });
    await expect(reset(t, ids, true, seenRevision)).rejects.toThrow(/changed in another tab/);
    expect((await t.run((ctx) => ctx.db.get(promptId)))?.content).toBe("wlk1.aXY.b2xk");
  });

  test("an edit must name the transcript revision", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    await expect(edit(t, ids, promptId, { transcriptRevision: undefined })).rejects.toThrow(
      /changed in another tab/,
    );
  });

  test("an edit that grows the row past the limit is refused with the plain message, nothing saved", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const seen = await snapshotSeen(t, ids, promptId);
    // The body alone fits the send limit; the row around it doesn't.
    const content = `wlk1.aXY.${"A".repeat(MAX_MESSAGE_BYTES - 9 - 8)}`;
    await expect(
      t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
        threadId: ids.threadId,
        messageId: promptId,
        content,
        attempts: true,
        ...seen,
      }),
    ).rejects.toThrow(EDIT_TOO_LONG_ERROR);
    const [prompt] = await rows(t, promptId, ids);
    expect(prompt?.updatedAt).toBe(seen.promptUpdatedAt);
  });

  test("an edit that doesn't name the prompt version is refused", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await expect(
      t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
        threadId: ids.threadId,
        messageId: promptId,
        content: "wlk1.aXY.ZWRpdGVk",
        attempts: true,
        replyId: ids.assistantId,
      }),
    ).rejects.toThrow(/changed in another tab/);
  });

  test("a current tab's edit without naming the reply is refused", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await expect(
      t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
        threadId: ids.threadId,
        messageId: promptId,
        content: "wlk1.aXY.ZWRpdGVk",
        attempts: true,
      }),
    ).rejects.toThrow(/changed in another tab/i);
  });

  test("an older tab's retry (id-less reset) of a legacy reply still works end to end", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    await settleReply(t, ids);
    expect((await reset(t, ids)).attemptId).toBeUndefined();
    const requests = fakeOpenRouter(async () => {});
    const { status, events } = await runLockedTurn(t, ids, null);
    expect(status).toBe(200);
    expect(events.map((event) => event.t)).toEqual(["delta", "done"]);
    expect(requests).toHaveLength(1);
    expect(await finish(t, ids)).toMatchObject({ written: true });
  }, 60_000);

  test("an older tab's reset of a row with an id is refused: reload, nothing written, its stale seal still can't match", async () => {
    const t = setup();
    const ids = await seed(t);
    const asBob = t.withIdentity(BOB);
    const before = await t.run((ctx) => ctx.db.get(ids.assistantId));
    await expect(
      asBob.mutation(api.lockedThreads.resetLockedTurn, {
        threadId: ids.threadId,
        assistantId: ids.assistantId,
      }),
    ).rejects.toThrow(/out of date.*reload/i);
    const after = await t.run((ctx) => ctx.db.get(ids.assistantId));
    expect(after).toEqual(before);
    expect(after?.lockedAttemptId).toBe("attempt-1");
    // The old tab's id-less seal is refused, and the newer stream's own
    // seal still lands.
    expect(await finish(t, ids)).toEqual({ written: false });
    expect(await finish(t, ids, "attempt-1")).toMatchObject({ written: true });
  });

  test("a sealed body over the row limit is refused before storage", async () => {
    const t = setup();
    const ids = await seed(t);
    await expect(
      t.withIdentity(BOB).mutation(api.lockedThreads.sendLockedMessage, {
        threadId: ids.threadId,
        content: `wlk1.aXY.${"A".repeat(MAX_MESSAGE_BYTES)}`,
        model: "Fast",
        thinking: false,
      }),
    ).rejects.toThrow(MESSAGE_TOO_LONG_ERROR);
  });
});

describe("each re-check works on its own", () => {
  test("dispatch gate: an SDK retry after the seat went is refused before it leaves", async () => {
    const t = setup();
    const ids = await seed(t);
    const chatRequests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) !== CHAT_COMPLETIONS) return new Response("not expected", { status: 400 });
        chatRequests.push(String(input));
        // The seat goes, then the provider fails in a way the SDK retries.
        await t.run((ctx) => ctx.db.patch(ids.seat, { status: "removed", updatedAt: Date.now() }));
        return new Response(JSON.stringify({ error: { message: "upstream" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const { events, row } = await runLockedTurn(t, ids);
    expect(chatRequests).toHaveLength(1);
    expect(events.at(-1)).toEqual({ t: "error", message: ACCESS_ENDED_NOTICE });
    expect(row?.content).toBe(ACCESS_ENDED_NOTICE);
  }, 60_000);

  test("timer re-read: a long step is cut off mid-stream, before its finish", async () => {
    const t = setup();
    const ids = await seed(t);
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
    const encoder = new TextEncoder();
    const TOTAL = 200;
    const chatRequests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== CHAT_COMPLETIONS) return new Response("not expected", { status: 400 });
        chatRequests.push(String(input));
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (payload: unknown) =>
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            for (let i = 0; i < TOTAL; i++) {
              if (init?.signal?.aborted) {
                controller.error(new DOMException("Cancelled", "AbortError"));
                return;
              }
              if (i === 3) {
                await t.run((ctx) => ctx.db.patch(ids.seat, { status: "removed", updatedAt: Date.now() }));
                // Past the 5 s poll interval, with no step boundary in sight.
                offset += 6_000;
              }
              send({ ...chunkBase, choices: [{ index: 0, delta: { content: `w${i} ` }, finish_reason: null }] });
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
            send({
              ...chunkBase,
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 10, completion_tokens: TOTAL, total_tokens: 10 + TOTAL },
            });
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }),
    );
    try {
      const { events, row } = await runLockedTurn(t, ids);
      const deltas = events.filter((event) => event.t === "delta").length;
      expect(deltas).toBeGreaterThan(0);
      expect(deltas).toBeLessThan(TOTAL);
      expect(events.some((event) => event.t === "done")).toBe(false);
      expect(events.at(-1)).toEqual({ t: "error", message: ACCESS_ENDED_NOTICE });
      expect(row?.content).toBe(ACCESS_ENDED_NOTICE);
      expect(chatRequests).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  }, 60_000);
});

describe("inline images in a locked turn are capped before anything runs", () => {
  /** A data URL decoding to just over `bytes`. */
  const dataUrlOver = (bytes: number) => `data:image/gif;base64,${"A".repeat(Math.ceil(((bytes + 3) * 4) / 3 / 4) * 4)}`;

  test.each([
    ["one image over 8 MB", [dataUrlOver(MAX_INLINE_IMAGE_BYTES)], /This image is 8\.1 MB\. Images in one locked message can total up to 8 MB\./],
    ["two that add up to over 8 MB", [dataUrlOver(4.5 * 1024 * 1024), dataUrlOver(3.5 * 1024 * 1024)], /add up to 8\.1 MB\. Images in one locked message can total up to 8 MB\./],
    ["something that isn't a string", [42], /can't be read/],
    ["a data URL with characters base64 doesn't use", ["data:image/png;base64,AA@A"], /can't be read/],
    ["a data URL whose base64 is cut short", ["data:image/png;base64,AAAAA"], /can't be read/],
    ["padding in the middle", ["data:image/png;base64,AA==AAAA"], /can't be read/],
    ["a type locked chats don't send", ["data:image/svg+xml;base64,AAAA"], /can't be read/],
    ["a data URL that isn't base64", ["data:image/png,AAAA"], /can't be read/],
    ["a link instead of a data URL", ["https://example.com/cat.png"], /can't be read/],
  ])("%s: 413 with the reason, no model call", async (_label, images, reason) => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const res = await t.withIdentity(BOB).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: ids.threadId,
        assistantId: ids.assistantId,
        model: "Fast",
        thinking: false,
        messages: [{ role: "user", content: "what is this part", images }],
        attemptId: "attempt-1",
      }),
    });
    expect(res.status).toBe(413);
    const event = JSON.parse((await res.text()).trim()) as { t: string; message: string };
    expect(event.t).toBe("error");
    expect(event.message).toMatch(reason);
    expect(requests).toHaveLength(0);
  }, 60_000);
});

describe("a locked turn's request is read with a cap and only carries text and images", () => {
  const post = (t: T, init: RequestInit) =>
    t.withIdentity(BOB).fetch("/locked-stream", { method: "POST", headers: { "content-type": "application/json" }, ...init });

  test("a chunked body past the cap gets the NDJSON 413, is never parsed, and isn't read to the end", async () => {
    const t = setup();
    await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const chunk = new Uint8Array(1024 * 1024).fill(0x41); // "AAAA...", not JSON
    const total = MAX_LOCKED_REQUEST_BYTES / chunk.byteLength + 20;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= total) return controller.close();
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const res = await post(t, { body, duplex: "half" } as RequestInit);
    // Parsed, it would be a 400 "not valid".
    expect(res.status).toBe(413);
    expect(JSON.parse((await res.text()).trim())).toEqual({ t: "error", message: LOCKED_REQUEST_TOO_LARGE_MESSAGE });
    expect(pulled).toBeLessThan(total);
    expect(requests).toHaveLength(0);
  }, 60_000);

  test("a declared Content-Length past the cap is refused before reading", async () => {
    const t = setup();
    await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const res = await post(t, {
      headers: { "content-type": "application/json", "content-length": String(MAX_LOCKED_REQUEST_BYTES + 1) },
      body: "{}",
    });
    expect(res.status).toBe(413);
    expect(JSON.parse((await res.text()).trim()).message).toBe(LOCKED_REQUEST_TOO_LARGE_MESSAGE);
    expect(requests).toHaveLength(0);
  }, 60_000);

  test("a message carrying a file's text is refused, not dropped", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const res = await post(t, {
      body: JSON.stringify({
        threadId: ids.threadId,
        assistantId: ids.assistantId,
        model: "Fast",
        thinking: false,
        messages: [{ role: "user", content: "read this", attachments: [{ name: "notes.txt", text: "compressor log" }] }],
        attemptId: "attempt-1",
      }),
    });
    expect(res.status).toBe(400);
    expect(JSON.parse((await res.text()).trim())).toEqual({ t: "error", message: LOCKED_IMAGES_ONLY_MESSAGE });
    expect(requests).toHaveLength(0);
  }, 60_000);

  test("a message may say it was copied from a shared chat, and nothing else rides along with that", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const send = (extra: Record<string, unknown>) =>
      post(t, {
        body: JSON.stringify({
          threadId: ids.threadId,
          assistantId: ids.assistantId,
          model: "Fast",
          thinking: false,
          messages: [{ role: "user", content: "read this", fromSharedChat: true, ...extra }],
          attemptId: "attempt-1",
        }),
      });
    const file = { attachments: [{ name: "notes.txt", text: "compressor log" }] };
    expect((await send(file)).status).toBe(400);
    expect((await send({ fromSharedChat: file })).status).toBe(400);
    expect((await send({ fromSharedChat: "compressor log" })).status).toBe(400);
    expect(requests).toHaveLength(0);

    const res = await send({});
    expect(await res.text()).toContain("Sealed soon.");
    expect(requests).toHaveLength(1);
  }, 60_000);

  test("sendLockedMessage has no field for attachments, so none can ride along", async () => {
    const t = setup();
    const ids = await seed(t);
    await expect(
      t.withIdentity(BOB).mutation(api.lockedThreads.sendLockedMessage, {
        threadId: ids.threadId,
        content: "wlk1.aXY.c2VhbGVk",
        model: "Fast",
        thinking: false,
        attempts: true,
        attachments: [{ name: "notes.txt", text: "compressor log" }],
      } as never),
    ).rejects.toThrow(/attachments/);
  }, 60_000);
});

describe("the locked request caps (enforced, not measured)", () => {
  const body = (ids: { threadId: Id<"threads">; assistantId: Id<"messages"> }, content: string, images?: string[]) =>
    JSON.stringify({
      threadId: ids.threadId,
      assistantId: ids.assistantId,
      model: "Fast",
      thinking: false,
      messages: [{ role: "user", content, ...(images ? { images } : {}) }],
      attemptId: "attempt-1",
    });

  test("one byte over 12 MiB gets the NDJSON 413", async () => {
    expect(MAX_LOCKED_REQUEST_BYTES).toBe(12 * 1024 * 1024);
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const small = body(ids, "");
    // Padded with spaces after the JSON: valid if it were read whole.
    const padded = small + " ".repeat(MAX_LOCKED_REQUEST_BYTES + 1 - small.length);
    expect(padded.length).toBe(MAX_LOCKED_REQUEST_BYTES + 1);
    const res = await t.withIdentity(BOB).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: padded,
    });
    expect(res.status).toBe(413);
    expect(JSON.parse((await res.text()).trim()).message).toBe(LOCKED_REQUEST_TOO_LARGE_MESSAGE);
    expect(requests).toHaveLength(0);
  }, 60_000);

  test("images at the 8 MiB cap plus a 1 MiB transcript are accepted and run", async () => {
    expect(MAX_INLINE_IMAGES_TOTAL_BYTES).toBe(8 * 1024 * 1024);
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    // Base64 for just under 8 MiB of image, in whole quads.
    const image = `data:image/png;base64,${"A".repeat(4 * Math.floor(MAX_INLINE_IMAGES_TOTAL_BYTES / 3))}`;
    const payload = body(ids, "x".repeat(1024 * 1024), [image]);
    expect(payload.length).toBeLessThanOrEqual(MAX_LOCKED_REQUEST_BYTES);
    const res = await t.withIdentity(BOB).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    expect(res.status).toBe(200);
    const events = (await res.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { t: string });
    expect(events.map((event) => event.t)).toEqual(["delta", "done"]);
    expect(requests).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }, 60_000);
});

describe("a locked request's shape is checked before it is parsed", () => {
  const post = (t: T, body: string) =>
    t.withIdentity(BOB).fetch("/locked-stream", { method: "POST", headers: { "content-type": "application/json" }, body });

  test("a body of tiny objects under the byte cap is refused, not parsed", async () => {
    const t = setup();
    await seed(t);
    const requests = fakeOpenRouter(async () => {});
    // Valid JSON, about 12 MiB of `{}`: parsed, it would be a 400 "not valid".
    const count = Math.floor((MAX_LOCKED_REQUEST_BYTES - 2) / 3);
    const body = `[${"{},".repeat(count - 1)}{}]`;
    expect(body.length).toBeLessThanOrEqual(MAX_LOCKED_REQUEST_BYTES);
    const res = await post(t, body);
    expect(res.status).toBe(413);
    expect(JSON.parse((await res.text()).trim())).toEqual({ t: "error", message: LOCKED_REQUEST_TOO_LARGE_MESSAGE });
    expect(requests).toHaveLength(0);
  }, 60_000);

  test("nesting past the depth limit is refused the same way", async () => {
    const t = setup();
    await seed(t);
    const res = await post(t, `${"[".repeat(MAX_LOCKED_REQUEST_DEPTH + 1)}${"]".repeat(MAX_LOCKED_REQUEST_DEPTH + 1)}`);
    expect(res.status).toBe(413);
  }, 60_000);

  test("a 12 MiB array of small numbers is refused, not parsed", async () => {
    const t = setup();
    await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const count = Math.floor((MAX_LOCKED_REQUEST_BYTES - 2) / 2);
    const body = `[${"1,".repeat(count - 1)}1]`;
    expect(body.length).toBeLessThanOrEqual(MAX_LOCKED_REQUEST_BYTES);
    const res = await post(t, body);
    expect(res.status).toBe(413);
    expect(JSON.parse((await res.text()).trim()).message).toBe(LOCKED_REQUEST_TOO_LARGE_MESSAGE);
    expect(requests).toHaveLength(0);
  }, 60_000);

  test("one object with a million keys is refused, not parsed", async () => {
    const t = setup();
    await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const keys = Array.from({ length: 1_000_000 }, (_, i) => `"${i.toString(36)}":0`);
    const body = `{${keys.join(",")}}`;
    expect(body.length).toBeLessThanOrEqual(MAX_LOCKED_REQUEST_BYTES);
    const res = await post(t, body);
    expect(res.status).toBe(413);
    expect(requests).toHaveLength(0);
  }, 60_000);

  test("values: commas and colons outside strings count, inside don't; a real long chat fits", () => {
    expect(jsonShapeProblem(`[${"1,".repeat(MAX_LOCKED_REQUEST_VALUES - 2)}1]`)).toBeNull();
    expect(jsonShapeProblem(`[${"1,".repeat(MAX_LOCKED_REQUEST_VALUES)}1]`)).toBe("values");
    expect(jsonShapeProblem(`["${",:".repeat(MAX_LOCKED_REQUEST_VALUES)}"]`)).toBeNull();
    const chat = JSON.stringify({
      threadId: "t",
      assistantId: "a",
      model: "Fast",
      thinking: false,
      messages: Array.from({ length: 5000 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "a, b: c" })),
      attemptId: "x",
    });
    expect(jsonShapeProblem(chat)).toBeNull();
  });

  test("counting: brackets inside strings and escaped quotes don't count; bytes and strings agree", () => {
    expect(jsonShapeProblem('{"a":"[[[[{{{{","b":"\\"[{"}')).toBeNull();
    expect(jsonShapeProblem(`[${"{},".repeat(MAX_LOCKED_REQUEST_CONTAINERS - 2)}{}]`)).toBeNull();
    expect(jsonShapeProblem(`[${"{},".repeat(MAX_LOCKED_REQUEST_CONTAINERS - 1)}{}]`)).toBe("containers");
    expect(jsonShapeProblem("[".repeat(MAX_LOCKED_REQUEST_DEPTH))).toBeNull();
    expect(jsonShapeProblem("[".repeat(MAX_LOCKED_REQUEST_DEPTH + 1))).toBe("depth");
    const tricky = `{"s":"\u00e9 \\" [ ${"\u{1F9CA}"}","m":[${"{},".repeat(MAX_LOCKED_REQUEST_CONTAINERS)}{}]}`;
    expect(jsonShapeProblem(new TextEncoder().encode(tricky))).toBe(jsonShapeProblem(tricky));
    expect(jsonShapeProblem(tricky)).toBe("containers");
  });
});

describe("a photo sent with no words reaches the model on the user's turn", () => {
  const photo = "data:image/png;base64,AAAA";
  /** Fake provider that keeps what it was sent. */
  function recordingOpenRouter() {
    const sent: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === CHAT_COMPLETIONS) {
          sent.push(JSON.parse(String(init?.body)));
          return textStep("A capacitor.");
        }
        return new Response("not expected", { status: 400 });
      }),
    );
    return sent;
  }
  const turn = (t: T, ids: { threadId: Id<"threads">; assistantId: Id<"messages"> }, messages: unknown[]) =>
    t.withIdentity(BOB).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: ids.threadId, assistantId: ids.assistantId, model: "Fast", thinking: false, messages, attemptId: "attempt-1" }),
    });

  test.each([
    ["first turn", []],
    ["after earlier turns", [{ role: "user", content: "identify a part" }, { role: "assistant", content: "please send a photo" }]],
  ])("%s: empty text plus an image is accepted and the image goes out on the last user message", async (_label, prior) => {
    const t = setup();
    const ids = await seed(t);
    const sent = recordingOpenRouter();
    const res = await turn(t, ids, [...prior, { role: "user", content: "", images: [photo] }]);
    expect(res.status).toBe(200);
    await res.text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toHaveLength(1);
    const last = sent[0]!.messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(JSON.stringify(last.content)).toContain(photo);
    // Only the user's own turn carries it.
    expect(sent[0]!.messages.slice(0, -1).some((message) => JSON.stringify(message.content).includes(photo))).toBe(false);
  }, 60_000);

  test("images on an assistant turn are refused (400), never answered without the photo", async () => {
    const t = setup();
    const ids = await seed(t);
    const sent = recordingOpenRouter();
    const res = await turn(t, ids, [
      { role: "user", content: "identify a part" },
      { role: "assistant", content: "please send a photo", images: [photo] },
    ]);
    expect(res.status).toBe(400);
    expect(sent).toHaveLength(0);
  }, 60_000);
});

describe("a locked turn with nothing to answer is refused before anything runs", () => {
  const photo = "data:image/png;base64,AAAA";
  const prior = [{ role: "user", content: "identify a part" }, { role: "assistant", content: "please send a photo" }];
  const post = (t: T, body: unknown) =>
    t.withIdentity(BOB).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test.each([
    ["blank text, no images (first turn)", [{ role: "user", content: "" }]],
    ["whitespace only, no images, after earlier turns", [...prior, { role: "user", content: "  \n\t" }]],
    ["blank text with an empty images list", [{ role: "user", content: "", images: [] }]],
    ["no content at all", [{ role: "user" }]],
    ["ends on the reply (an older tab retrying a photo-only prompt)", prior],
    ["a last message that isn't an object", [...prior, null]],
  ])("%s: plain 400, no read, no model call, nothing written", async (_label, messages) => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const before = await t.run((ctx) => ctx.db.get(ids.assistantId));
    const res = await post(t, { threadId: ids.threadId, assistantId: ids.assistantId, model: "Fast", thinking: false, messages, attemptId: "attempt-1" });
    expect(res.status).toBe(400);
    expect(JSON.parse((await res.text()).trim())).toEqual({ t: "error", message: LOCKED_EMPTY_PROMPT_MESSAGE });
    expect(requests).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.get(ids.assistantId))).toEqual(before);
  }, 60_000);

  test("refused before any read: a thread that doesn't exist still gets the prompt message", async () => {
    const t = setup();
    await seed(t);
    const requests = fakeOpenRouter(async () => {});
    const res = await post(t, { threadId: "not-a-thread", assistantId: "not-a-reply", model: "Fast", thinking: false, messages: [{ role: "user", content: " " }] });
    expect(res.status).toBe(400);
    expect(JSON.parse((await res.text()).trim()).message).toBe(LOCKED_EMPTY_PROMPT_MESSAGE);
    expect(requests).toHaveLength(0);
  }, 60_000);

  test.each([
    ["a photo with no words", [{ role: "user", content: "", images: [photo] }]],
    ["a photo with no words after earlier turns", [...prior, { role: "user", content: "", images: [photo] }]],
    ["text (an older tab, no attempt id, legacy row)", [{ role: "user", content: "check the walk-in" }]],
  ])("still runs: %s", async (label, messages) => {
    const t = setup();
    const legacy = label.startsWith("text");
    const ids = await seed(t, { legacyRow: legacy });
    const requests = fakeOpenRouter(async () => {});
    const res = await post(t, {
      threadId: ids.threadId,
      assistantId: ids.assistantId,
      model: "Fast",
      thinking: false,
      messages,
      ...(legacy ? {} : { attemptId: "attempt-1" }),
    });
    expect(res.status).toBe(200);
    await res.text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toHaveLength(1);
  }, 60_000);
});
