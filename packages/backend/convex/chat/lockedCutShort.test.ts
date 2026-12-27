/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { MODEL_IDS } from "../inference/billing";
import schema from "../schema";

/* A locked reply that ends early. Only the tab can save it, and it goes by the
   last line it is sent: "done" saves a finished reply. After "error" it keeps
   the text it has as a stopped one, or shows the message if there is none
   (apps/v2/lib/locked/use-locked-thread.ts). */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const NOT_FINISHED = "FES AI couldn't finish this reply. Try again.";

const CHUNK = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: MODEL_IDS.Fast };
const says = (content: string) => ({ ...CHUNK, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] });
const ends = (reason: string) => ({ ...CHUNK, choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const written = says("Check the fan.");

/** What the model sends. `stays` leaves the connection open, until `finish` sends the rest. */
function provide(chunks: object[], { stays = false } = {}) {
  let finish = (_rest: object[]) => {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/key")) return Response.json({ data: { label: "test" } });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (chunk: object) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
        finish = (rest) => {
          rest.forEach(send);
          controller.close();
        };
        chunks.forEach(send);
        if (!stays) return controller.close();
        init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  return { finish: (rest: object[]) => finish(rest) };
}

/** Bob, on his own OpenRouter key, asks one question in a locked chat. `stop` is his Stop button. */
async function open() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("zeroRetentionModels", { slugs: [MODEL_IDS.Fast], updatedAt: 1 }));
  const bob = t.withIdentity(BOB);
  await bob.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: "sk-or-" + "test-bob-0001" });
  const { threadId } = await bob.mutation(api.lockedThreads.createLockedThread, {
    lock: { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" },
    lockedTitle: "wlk1.aXY.c2VhbGVk",
  });
  const { assistantId, attemptId } = await bob.mutation(api.lockedThreads.sendLockedMessage, {
    threadId,
    content: "wlk1.aXY.c2VhbGVk",
    model: "Fast",
    thinking: false,
    attempts: true,
  });
  const response = await bob.fetch("/locked-stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId,
      assistantId,
      attemptId,
      model: "Fast",
      thinking: false,
      messages: [{ role: "user", content: "Why is the walk-in warm?" }],
    }),
  });
  const stop = () =>
    bob.mutation(api.lockedThreads.finishLockedTurn, {
      threadId,
      assistantId,
      attemptId,
      content: "wlk1.aXY.c2VhbGVk",
      status: "stopped",
    });
  return { response, stop };
}

const ask = async () => (await open()).response;

const linesOf = async (response: Response) =>
  (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as { t: string; message?: string });

beforeEach(() => {
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  ["the connection to the model closes", [written]],
  ["the provider gives up without a reason", [written, ends("error")]],
])("%s partway: the text, then that it isn't finished", async (_how, chunks) => {
  provide(chunks);
  expect(await linesOf(await ask())).toEqual([
    { t: "delta", v: "Check the fan." },
    { t: "error", message: NOT_FINISHED },
  ]);
});

test("the model is still silent at the time limit: the text, then that it was stopped", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  provide([written], { stays: true });
  const lines = linesOf(await ask());
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(await lines).toEqual([
    { t: "delta", v: "Check the fan." },
    { t: "error", message: "This reply took too much time. FES AI stopped it." },
  ]);
});

test("a reply with nothing in it isn't saved as a finished one", async () => {
  provide([ends("stop")]);
  expect(await linesOf(await ask())).toEqual([{ t: "error", message: NOT_FINISHED }]);
});

test.each(["stop", "length"])("a reply that ends with %s is finished", async (reason) => {
  provide([written, ends(reason)]);
  expect((await linesOf(await ask())).map((line) => line.t)).toEqual(["delta", "done"]);
});

/* Convex ends the whole action when a request's signal is aborted twice, and
   whatever the turn still had to do is lost (docs/fes/cloud/connector-reliability.md). */
test("a tab that stops the reply and then closes cancels the request once", async () => {
  const abort = AbortController.prototype.abort;
  let repeats = 0;
  vi.spyOn(AbortController.prototype, "abort").mockImplementation(function (this: AbortController, reason) {
    if (this.signal.aborted) repeats += 1;
    abort.call(this, reason);
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});

  const model = provide([written], { stays: true });
  const { response, stop } = await open();
  const reader = response.body!.getReader();
  await reader.read();
  await stop();
  await reader.cancel();
  model.finish([ends("stop")]);

  const event = (name: string) => ["locked_turn", expect.objectContaining({ event: name })];
  await vi.waitFor(() => expect(log.mock.calls).toEqual(expect.arrayContaining([event("client_gone")])));
  expect(log.mock.calls).toEqual(expect.arrayContaining([event("turn_settled")]));
  expect(repeats).toBe(0);
});
