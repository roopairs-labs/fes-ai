/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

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
    // Titles and anything else: refused, so nothing depends on them.
    return new Response("not expected", { status: 500 });
  });
  vi.stubGlobal("fetch", fetch);
  return { chatSteps, afterRevocation };
}

async function runTurn(t: T) {
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "write me a cooler plan" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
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
  test("a text-only reply is aborted on the first access poll after removal", async () => {
    const t = setup();
    const seat = await seatBob(t);
    let opened!: () => void;
    const started = new Promise<void>((resolve) => {
      opened = resolve;
    });
    let abortedAt: number | undefined;
    let requests = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const { stream } = JSON.parse(String(init?.body ?? "{}"));
      if (String(input) !== CHAT_COMPLETIONS || !stream) return new Response(null, { status: 500 });
      requests++;
      const chunk = { ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", content: "Checking" }, finish_reason: null }] };
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
          init?.signal?.addEventListener("abort", () => {
            abortedAt = Date.now();
            controller.error(new DOMException("Cancelled", "AbortError"));
          }, { once: true });
          opened();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });

    // Do not drain all timers while the reply is open: that would also fire
    // the model timeout and make it indistinguishable from an access stop.
    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "check the cooler" });
    await vi.advanceTimersByTimeAsync(0);
    await started;
    await vi.advanceTimersByTimeAsync(400);
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
    const removedAt = Date.now();
    await vi.advanceTimersByTimeAsync(4400);
    expect(abortedAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(800);
    expect(abortedAt).toBeDefined();
    expect(abortedAt! - removedAt).toBeLessThanOrEqual(5400);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const reply = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.role === "assistant"),
    );
    expect(requests).toBe(1);
    expect(reply?.status).toBe("complete");
    expect(reply?.content).toContain(ACCESS_ENDED_NOTICE);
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
