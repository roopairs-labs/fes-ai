/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { MAX_MESSAGE_BYTES, MESSAGE_TOO_LONG_ERROR } from "../messageLimits";
import { encryptSecret } from "../inference/crypto";
import { MODEL_IDS } from "../inference/billing";
import schema from "../schema";
import { ACCESS_ENDED_NOTICE } from "./guard";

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
    expect(await finish(t, ids, "attempt-1")).toEqual({ written: true });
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
    expect(await finish(t, ids)).toEqual({ written: true });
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
    const first = await asBob.mutation(api.lockedThreads.resetLockedTurn, {
      threadId: ids.threadId,
      assistantId: sent.assistantId,
      attempts: true,
    });
    const second = await asBob.mutation(api.lockedThreads.resetLockedTurn, {
      threadId: ids.threadId,
      assistantId: sent.assistantId,
      attempts: true,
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
    ).toEqual({ written: true });
  });

  const addPrompt = (t: T, ids: { threadId: Id<"threads">; assistantId: Id<"messages"> }) =>
    t.run(async (ctx) => {
      const reply = await ctx.db.get(ids.assistantId);
      return await ctx.db.insert("messages", {
        threadId: ids.threadId,
        userId: "bob",
        role: "user",
        content: "wlk1.aXY.b2xk",
        sealed: true,
        createdAt: (reply?.createdAt ?? Date.now()) - 1,
        updatedAt: (reply?.createdAt ?? Date.now()) - 1,
      });
    });
  const edit = (
    t: T,
    ids: { threadId: Id<"threads"> },
    messageId: Id<"messages">,
    attempts?: boolean,
  ) =>
    t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
      threadId: ids.threadId,
      messageId,
      content: "wlk1.aXY.ZWRpdGVk",
      ...(attempts !== undefined ? { attempts } : {}),
    });

  test("an older tab's edit is refused when the reply it regenerates has an id: reload, nothing written", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    const before = await t.run(async (ctx) => [
      await ctx.db.get(promptId),
      await ctx.db.get(ids.assistantId),
    ]);
    await expect(edit(t, ids, promptId)).rejects.toThrow(/out of date.*reload/i);
    const after = await t.run(async (ctx) => [
      await ctx.db.get(promptId),
      await ctx.db.get(ids.assistantId),
    ]);
    expect(after).toEqual(before);
  });

  const settleReply = (t: T, ids: { assistantId: Id<"messages"> }) =>
    t.run((ctx) =>
      ctx.db.patch(ids.assistantId, { status: "complete", content: "wlk1.aXY.b2xkLXJlcGx5" }),
    );
  const reset = (
    t: T,
    ids: { threadId: Id<"threads">; assistantId: Id<"messages"> },
    attempts?: boolean,
  ) =>
    t.withIdentity(BOB).mutation(api.lockedThreads.resetLockedTurn, {
      threadId: ids.threadId,
      assistantId: ids.assistantId,
      ...(attempts !== undefined ? { attempts } : {}),
    });

  test("a current tab's edit saves the prompt and reopens the reply under a new attempt, in one step", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const reopened = await edit(t, ids, promptId, true);
    expect(reopened?.assistantId).toBe(ids.assistantId);
    expect(reopened?.attemptId).toEqual(expect.any(String));
    expect(reopened?.attemptId).not.toBe("attempt-1");
    const [prompt, reply] = await t.run(async (ctx) => [
      await ctx.db.get(promptId),
      await ctx.db.get(ids.assistantId),
    ]);
    expect(prompt?.content).toBe("wlk1.aXY.ZWRpdGVk");
    expect(reply?.status).toBe("streaming");
    expect(reply?.content).toBe("");
    expect(reply?.lockedAttemptId).toBe(reopened?.attemptId);
    // The old attempt is over; the new one seals.
    expect(await finish(t, ids, "attempt-1")).toEqual({ written: false });
    expect(await finish(t, ids, reopened?.attemptId)).toEqual({ written: true });
  });

  test("an edit with no reply after it just saves the prompt", async () => {
    const t = setup();
    const ids = await seed(t);
    const promptId = await t.run(async (ctx) => {
      const reply = await ctx.db.get(ids.assistantId);
      return await ctx.db.insert("messages", {
        threadId: ids.threadId,
        userId: "bob",
        role: "user",
        content: "wlk1.aXY.bGFzdA",
        sealed: true,
        createdAt: (reply?.createdAt ?? 0) + 1,
        updatedAt: (reply?.createdAt ?? 0) + 1,
      });
    });
    expect(await edit(t, ids, promptId, true)).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(promptId)))?.content).toBe("wlk1.aXY.ZWRpdGVk");
    expect((await t.run((ctx) => ctx.db.get(ids.assistantId)))?.lockedAttemptId).toBe("attempt-1");
  });

  test("an older tab's edit then reset over a legacy reply works end to end", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    const reopened = await edit(t, ids, promptId);
    expect(reopened).toEqual({ assistantId: ids.assistantId, attemptId: undefined });
    let reply = await t.run((ctx) => ctx.db.get(ids.assistantId));
    expect(reply?.status).toBe("streaming");
    expect(reply?.content).toBe("");
    expect(reply?.lockedAttemptId).toBeUndefined();
    // The older tab's own reset follows: a legacy pending row, harmless.
    expect((await reset(t, ids)).attemptId).toBeUndefined();
    const requests = fakeOpenRouter(async () => {});
    const { status, events } = await runLockedTurn(t, ids, null);
    expect(status).toBe(200);
    expect(events.map((event) => event.t)).toEqual(["delta", "done"]);
    expect(requests).toHaveLength(1);
    expect(await finish(t, ids)).toEqual({ written: true });
    reply = await t.run((ctx) => ctx.db.get(ids.assistantId));
    expect(reply?.status).toBe("complete");
    expect((await t.run((ctx) => ctx.db.get(promptId)))?.content).toBe("wlk1.aXY.ZWRpdGVk");
  }, 60_000);

  test("race: older tab edits, a newer tab retries, then the older tab's reset: never an edited prompt over the old reply", async () => {
    const t = setup();
    const ids = await seed(t, { legacyRow: true });
    const promptId = await addPrompt(t, ids);
    await settleReply(t, ids);
    // 1. Older tab saves its edit: the old reply is reopened in the same
    //    step, so there is no moment with the edited prompt over it.
    await edit(t, ids, promptId);
    const between = await t.run((ctx) => ctx.db.get(ids.assistantId));
    expect(between?.content).toBe("");
    expect(between?.status).toBe("streaming");
    // 2. A newer tab retries the reply and takes it under an attempt id.
    const newer = await reset(t, ids, true);
    expect(newer.attemptId).toEqual(expect.any(String));
    // 3. The older tab's separate reset now arrives: refused, reload.
    await expect(reset(t, ids)).rejects.toThrow(/out of date.*reload/i);
    const [prompt, reply] = await t.run(async (ctx) => [
      await ctx.db.get(promptId),
      await ctx.db.get(ids.assistantId),
    ]);
    expect(prompt?.content).toBe("wlk1.aXY.ZWRpdGVk");
    // The reply to the old text is gone; the newer tab's attempt owns it.
    expect(reply?.content).toBe("");
    expect(reply?.status).toBe("streaming");
    expect(reply?.lockedAttemptId).toBe(newer.attemptId);
    // The older tab can't seal over it; the newer tab can.
    expect(await finish(t, ids)).toEqual({ written: false });
    expect(await finish(t, ids, newer.attemptId)).toEqual({ written: true });
  });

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
    expect(await finish(t, ids, "attempt-1")).toEqual({ written: true });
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
