/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";
import { ACCESS_ENDED_NOTICE } from "./guard";

/* Access that ends partway through a streamed turn still settles what the
   turn already spent. Each test pins the revocation inside one provider
   request (the empty-reply repair, the image paint) and checks that the
   turn ends with the access notice, sends nothing further, and records the
   usage that request already incurred. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const IMAGES = "https://openrouter.ai/api/v1/images";
// A 1x1 PNG.
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seatBob(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

const removeSeat = (t: T, seat: Id<"memberships">) =>
  t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));

const lastReply = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.role === "assistant").at(-1));

/**
 * Runs the turn and its follow-ups. Each clock step happens inside
 * convex-test's timer pump (so timer callbacks keep the test's context),
 * `onStep` runs before each one, and the fake clock moves at most
 * `maxFakeMs` (default: not at all, only timers already due run).
 */
async function drive(t: T, { maxFakeMs = 0, onStep }: { maxFakeMs?: number; onStep?: () => void } = {}) {
  let budget = maxFakeMs;
  await t.finishAllScheduledFunctions(() => {
    onStep?.();
    const step = Math.min(20, budget);
    budget -= step;
    vi.advanceTimersByTime(step);
  });
}

// Load the turn's module graph once, outside any timer pump (see
// deferredAccess.test.ts: a cold load can outlast convex-test's pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

const usage = (prompt: number, completion: number, cost: number) => ({
  prompt_tokens: prompt,
  completion_tokens: completion,
  total_tokens: prompt + completion,
  cost,
});
const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };

/** A streamed model step that ends with no visible text. */
function emptyStreamedStep(): Response {
  const chunks = [
    { ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] },
    { ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: usage(20, 10, 0.001) },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A non-streamed completion (the repair pass) that also comes back empty. */
function emptyCompletion(): Response {
  return Response.json({
    id: "gen-2",
    object: "chat.completion",
    created: 1,
    model: "test/model",
    choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "stop" }],
    usage: usage(100, 7, 0.002),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("access ended mid-turn still settles what was spent", () => {
  test("removed during the empty-reply repair: no second repair, the notice, and the repair's usage kept", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const repairs: unknown[] = [];
    const afterRevocation: string[] = [];
    let revoked = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (revoked) afterRevocation.push(url);
      const raw = String(init?.body ?? "{}");
      const body = JSON.parse(raw) as { stream?: boolean };
      if (url !== CHAT_COMPLETIONS) return new Response("not expected", { status: 400 });
      if (body.stream === true) return emptyStreamedStep();
      // Titles are refused (400: not retried); only the repair pass carries its instruction.
      if (!raw.includes("Tool use for this reply is over")) return new Response("not expected", { status: 400 });
      repairs.push(body);
      if (repairs.length === 1) {
        // The seat goes while the first repair request is in flight.
        await removeSeat(t, seat);
        revoked = true;
        return emptyCompletion();
      }
      return Response.json({ choices: [{ index: 0, message: { role: "assistant", content: "Recovered." } }] });
    });

    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "check the walk-in" });
    const startedAt = Date.now();
    await drive(t);
    // The clock never moved, so no poll ran: the repair's own gated request
    // is what saw the loss.
    expect(Date.now()).toBe(startedAt);

    const reply = await lastReply(t);
    expect(repairs).toHaveLength(1);
    expect(afterRevocation).toEqual([]);
    expect(reply?.status).toBe("complete");
    expect(reply?.content).toBe(ACCESS_ENDED_NOTICE);
    // The step and the empty repair were both paid for.
    expect(reply?.inputTokens).toBe(120);
    expect(reply?.outputTokens).toBe(17);
    expect(reply?.usageCost).toBeCloseTo(0.003, 6);
  });

  test("the poll ends an image turn as its priced paint arrives: no image is kept, the paint still bills", async () => {
    const t = setup();
    const seat = await seatBob(t);
    // His own OpenRouter key, so the turn isn't moved to the free tier's model.
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
    const keyCipher = await encryptSecret("sk-or-" + "bob-own", "modelKeys");
    await t.run((ctx) =>
      ctx.db.insert("userModelKeys", {
        userId: "bob",
        provider: "openrouter",
        keyCipher,
        last4: "-own",
        status: "valid",
        createdAt: Date.now(),
      }),
    );
    let deliver!: () => void;
    const delivered = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    let paints = 0;
    let abortedAt: number | undefined;
    let removedAt: number | undefined;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== IMAGES) return new Response("not expected", { status: 400 });
      paints++;
      init?.signal?.addEventListener("abort", () => (abortedAt = Date.now()), { once: true });
      // The seat goes while the paint is out; the provider still answers
      // after the access poll has stopped the turn and aborted the request.
      await removeSeat(t, seat);
      removedAt = Date.now();
      await delivered;
      return Response.json({ data: [{ b64_json: PIXEL, media_type: "image/png" }], usage: { cost: 0.04 } });
    });

    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
      content: "a walk-in cooler",
      options: { thinking: false, search: false, model: "Image" },
    });
    await drive(t, {
      maxFakeMs: Infinity,
      // Release the priced answer only once the access poll (every 5 s) has
      // aborted the request: the access-ended branch is what handles it.
      onStep: () => {
        if (abortedAt !== undefined) deliver();
      },
    });
    expect(abortedAt).toBeDefined();
    expect(abortedAt! - removedAt!).toBeGreaterThan(0);
    expect(abortedAt! - removedAt!).toBeLessThanOrEqual(5_400);

    const reply = await lastReply(t);
    expect(paints).toBe(1);
    expect(reply?.status).toBe("complete");
    expect(reply?.content).toContain(ACCESS_ENDED_NOTICE);
    expect(reply?.attachments ?? []).toEqual([]);
    // Billed at the image markup (2x what the provider charged).
    expect(reply?.usageCost).toBeCloseTo(0.08, 6);
  });
});
