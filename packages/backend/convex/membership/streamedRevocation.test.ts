/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { ACCESS_ENDED_NOTICE } from "./guard";

/* Revocation during a streamed turn. A fake OpenRouter answers the first
   model step with a tool call and removes the member's seat while that
   step is in flight. Nothing after that point may reach a provider or
   write an artifact: no second model step, no tool body, no document row.
   The reply ends with the access notice. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";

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

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };

/** One streamed model step that calls `name` with its JSON input in pieces. */
function toolCallStep(name: string, argumentPieces: string[]): Response {
  const chunks = [
    {
      ...chunkBase,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: "" } }],
          },
          finish_reason: null,
        },
      ],
    },
    ...argumentPieces.map((piece) => ({
      ...chunkBase,
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: piece } }] }, finish_reason: null }],
    })),
    {
      ...chunkBase,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A fake network: streamed chat steps get `firstStep`, after revoking the seat. */
function fakeOpenRouter(t: T, seat: Id<"memberships">, firstStep: () => Response) {
  const chatSteps: unknown[] = [];
  // Every request sent after the seat was removed, whatever it was for.
  const afterRevocation: string[] = [];
  let revoked = false;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (revoked) afterRevocation.push(url);
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (url === CHAT_COMPLETIONS && body.stream === true) {
      chatSteps.push(body);
      if (chatSteps.length === 1) {
        // The seat goes while the first step is in flight.
        await t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
        revoked = true;
        return firstStep();
      }
      return toolCallStep("calculate", ['{"expression":"2+2"}']);
    }
    // Titles and anything else: refused (400, so not retried after a
    // backoff the held clock would never reach), so nothing depends on them.
    return new Response("not expected", { status: 400 });
  });
  vi.stubGlobal("fetch", fetch);
  return { chatSteps, afterRevocation };
}

// Load the turn's module graph once, outside any timer pump: convex-test's
// pumps are MessageChannel turns, far quicker than a cold module load, so a
// cold first turn could exhaust their 10,000-pump cap.
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

async function runTurn(t: T) {
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "write me a cooler plan" });
  // The fake clock stands still (only timers already due run), so neither
  // the 400 ms stop poll nor the 5 s access poll can fire: the guard under
  // test, with the revocation pinned inside the first model step, is what
  // ends the turn. vi.runAllTimers also kept the self-rescheduling stop poll
  // spinning convex-test's 10,000-pump cap.
  const startedAt = Date.now();
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(Date.now()).toBe(startedAt);
  return await t.run(async (ctx) => {
    const messages = await ctx.db.query("messages").collect();
    return {
      reply: messages.filter((m) => m.role === "assistant").at(-1),
      documents: await ctx.db.query("documents").collect(),
      htmlArtifacts: await ctx.db.query("htmlArtifacts").collect(),
    };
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

describe("revoked during a streamed turn", () => {
  test.each(["active", "removed"] as const)("text-only stream: seat is %s at the first poll", async (status) => {
    const t = setup();
    const seat = await seatBob(t);
    const encoder = new TextEncoder();
    let openedAt: number | undefined;
    let abortedAfter: number | undefined;
    let requests = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const { stream } = JSON.parse(String(init?.body ?? "{}"));
      if (String(input) !== CHAT_COMPLETIONS || !stream) return new Response(null, { status: 500 });
      requests++;
      // Identical timing in both cases. Change the seat only after dispatch.
      await t.run((ctx) => ctx.db.patch(seat, { status, updatedAt: Date.now() }));
      const start = Date.now();
      openedAt = start;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (content: string, finish: string | null) => {
            const chunk = {
              ...chunkBase,
              choices: [{ index: 0, delta: { content }, finish_reason: finish }],
            };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          };
          send("Checking", null);
          const finish = setTimeout(() => {
            send(" complete.", null);
            send("", "stop");
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          }, 6_500);
          init?.signal?.addEventListener("abort", () => {
            abortedAfter = Date.now() - start;
            clearTimeout(finish);
            controller.error(new DOMException("Cancelled", "AbortError"));
          }, { once: true });
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });

    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "check the cooler" });
    // The poll must run inside convex-test's context. Advancing the clock
    // outside the pump makes even an active seat look like a failed read.
    await t.finishAllScheduledFunctions(() => {
      vi.advanceTimersByTime(openedAt === undefined ? 0 : 20);
    });
    const reply = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.role === "assistant"),
    );
    expect(requests).toBe(1);
    expect(reply?.status).toBe("complete");
    if (status === "active") {
      expect(abortedAfter).toBeUndefined();
      expect(reply?.content).toBe("Checking complete.");
    } else {
      // Five-second access check on the 400 ms status timer.
      expect(abortedAfter).toBeGreaterThanOrEqual(5_000);
      expect(abortedAfter).toBeLessThanOrEqual(5_400);
      expect(reply?.content).toContain(ACCESS_ENDED_NOTICE);
      expect(reply?.content).not.toContain("complete.");
    }
  });

  test("a streamed document is never written and no second model step is sent", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const { chatSteps, afterRevocation } = fakeOpenRouter(t, seat, () =>
      toolCallStep("createDocument", ['{"title":"Cooler plan",', '"content":"Step one: check the ', 'door seal."}']),
    );

    const { reply, documents } = await runTurn(t);

    expect(chatSteps).toHaveLength(1);
    expect(afterRevocation).toEqual([]);
    expect(documents).toEqual([]);
    expect(reply?.status).toBe("complete");
    expect(reply?.content).toContain(ACCESS_ENDED_NOTICE);
    expect((reply?.phases ?? []).some((phase) => "pending" in phase && phase.pending)).toBe(false);
  });

  test("a tool call after revocation runs no tool body and sends no second step", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const { chatSteps, afterRevocation } = fakeOpenRouter(t, seat, () =>
      toolCallStep("calculate", ['{"expression":', '"6*7"}']),
    );

    const { reply } = await runTurn(t);

    expect(chatSteps).toHaveLength(1);
    expect(afterRevocation).toEqual([]);
    expect((reply?.phases ?? []).some((phase) => phase.kind === "calc" && "result" in phase)).toBe(false);
    expect(reply?.status).toBe("complete");
    expect(reply?.content).toContain(ACCESS_ENDED_NOTICE);
  });
});
