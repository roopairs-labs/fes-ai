/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Id } from "../_generated/dataModel";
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

async function seed(t: T) {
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

  test("thread unlocked mid-turn: same stop, nothing more sent", async () => {
    const t = setup();
    const ids = await seed(t);
    const requests = fakeOpenRouter(async () => {
      await t.run((ctx) => ctx.db.patch(ids.threadId, { lock: undefined }));
    });
    const { events } = await runLockedTurn(t, ids);
    expect(events.some((event) => event.t === "done")).toBe(false);
    expect(events.at(-1)).toEqual({ t: "error", message: ACCESS_ENDED_NOTICE });
    expect(requests).toHaveLength(1);
  }, 60_000);
});
