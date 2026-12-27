/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* A reply shows on screen as far as its text has been saved, and it is saved
   by the sentence (replyLines.test.ts). The opening words are the exception:
   someone is looking at an empty reply until they land. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";

// Load the turn's module graph once, outside the first test's time limit.
beforeAll(async () => {
  await Promise.all(["/convex/messages.ts", "/convex/inference.ts"].map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Asks a question of a model that says only what the test tells it to. Every
 *  request to it is one step of the reply. */
async function ask() {
  const steps: ReadableStreamDefaultController<Uint8Array>[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (String(input) !== CHAT_COMPLETIONS || request.stream !== true) {
      return new Response("not expected", { status: 400 });
    }
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void steps.push(controller) });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  const send = (choice: object, usage?: object) =>
    steps
      .at(-1)!
      .enqueue(
        new TextEncoder().encode(
          `data: ${JSON.stringify({ id: "gen-1", model: "test/model", choices: [{ index: 0, ...choice }], usage })}\n\n`,
        ),
      );
  const ends = (finish_reason: string) => {
    send({ delta: {}, finish_reason }, { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
    steps.at(-1)!.close();
  };

  const t = convexTest(schema, modules);
  streaming.register(t);
  const bob = t.withIdentity(BOB);
  const { threadId, assistantId, streamId } = await bob.mutation(api.messages.sendUserMessage, {
    content: "what is 12% of 450?",
  });
  const onScreen = async () => (await bob.query(api.messages.getStreamBody, { streamId: streamId as string })).text;
  return {
    step: (count: number) => vi.waitFor(() => expect(steps).toHaveLength(count), { timeout: 10_000 }),
    says: (content: string) => send({ delta: { role: "assistant", content } }),
    calculates: (expression: string) => {
      const call = { name: "calculate", arguments: JSON.stringify({ expression }) };
      send({ delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-1", type: "function", function: call }] } });
      ends("tool_calls");
    },
    finishes: async () => {
      ends("stop");
      await vi.waitFor(
        async () => {
          const { page } = await bob.query(api.messages.listPage, { threadId, paginationOpts: { numItems: 5, cursor: null } });
          expect(page.find((message) => message.id === assistantId)).toMatchObject({ status: "complete" });
        },
        { timeout: 5_000 },
      );
    },
    onScreen,
    shows: (text: string) => vi.waitFor(async () => expect(await onScreen()).toBe(text), { timeout: 5_000 }),
  };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 200));

test("the first words show before their sentence ends", async () => {
  const chat = await ask();
  await chat.step(1);
  chat.says("The coil");
  await chat.shows("The coil");
  await pause();
  chat.says(" is dirty");
  await chat.shows("The coil is dirty");
  await chat.finishes();
});

test("an empty line before them isn't the end of their line", async () => {
  const chat = await ask();
  await chat.step(1);
  chat.says("\n\nThe coil");
  await chat.shows("\n\nThe coil");
  await pause();
  chat.says(" is dirty");
  await chat.shows("\n\nThe coil is dirty");
  await chat.finishes();
});

test("after that, text shows by the sentence", async () => {
  const chat = await ask();
  await chat.step(1);
  chat.says("The coil is dirty.");
  await chat.shows("The coil is dirty.");
  await pause();
  chat.says(" Turn the unit off");
  await pause();
  expect(await chat.onScreen()).toBe("The coil is dirty.");
  chat.says(" first.");
  await chat.shows("The coil is dirty. Turn the unit off first.");
  await chat.finishes();
});

test("the text after a tool card has first words too", async () => {
  const chat = await ask();
  await chat.step(1);
  chat.says("Let me work that out.");
  chat.calculates("450 * 0.12");
  await chat.step(2);
  chat.says("Twelve percent");
  await chat.shows("Let me work that out.Twelve percent");
  await chat.finishes();
});

test("half an emoji still waits for its other half", async () => {
  const chat = await ask();
  await chat.step(1);
  const [first, second] = ["\ud83d", "\udd27"];
  chat.says(`Tools ${first}`);
  await chat.shows("Tools ");
  await pause();
  chat.says(`${second} ready`);
  await chat.shows("Tools \ud83d\udd27 ready");
  await chat.finishes();
});
