/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* A reply shows on screen as far as its text has been saved. A list or a table
   often has no full stop in it, so each finished line has to be saved too, or
   the person looks at an empty reply until the last one is written. */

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

/** Asks a question of a model that says only what the test tells it to. */
async function ask() {
  let model!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (controller) => void (model = controller) });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (String(input) !== CHAT_COMPLETIONS || request.stream !== true) {
      return new Response("not expected", { status: 400 });
    }
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  const send = (choice: object, usage?: object) =>
    model.enqueue(
      new TextEncoder().encode(
        `data: ${JSON.stringify({ id: "gen-1", model: "test/model", choices: [{ index: 0, ...choice }], usage })}\n\n`,
      ),
    );

  const t = convexTest(schema, modules);
  streaming.register(t);
  const bob = t.withIdentity(BOB);
  const { threadId, assistantId, streamId } = await bob.mutation(api.messages.sendUserMessage, {
    content: "what should I check?",
  });
  return {
    says: (pieces: string[]) => {
      for (const content of pieces) send({ delta: { role: "assistant", content } });
    },
    finishes: () => {
      send({ delta: {}, finish_reason: "stop" }, { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
      model.close();
    },
    onScreen: async () =>
      (await bob.query(api.messages.getStreamBody, { streamId: streamId as string })).text,
    reply: async () =>
      (await bob.query(api.messages.listPage, { threadId, paginationOpts: { numItems: 5, cursor: null } })).page.find(
        (message) => message.id === assistantId,
      ),
  };
}

/** The way a model sends text: a word at a time, with a line break stuck to
 *  the start of the word after it. */
const pieces = (text: string) => text.split(/(?=\s)/);

test.each([
  {
    name: "a list",
    written: "- Check the door gasket\n- Clean the condenser coil\n",
    rest: "- Look for ice on the evaporator",
  },
  {
    name: "a table",
    written: "| Check | How often |\n|---|---|\n| Door gasket | Weekly |\n",
    rest: "| Condenser coil | Monthly |",
  },
])("$name without full stops is on screen line by line", async ({ written, rest }) => {
  const chat = await ask();
  chat.says(pieces(written + rest));
  await vi.waitFor(async () => expect(await chat.onScreen()).toBe(written), { timeout: 5_000 });

  chat.finishes();
  await vi.waitFor(
    async () => expect(await chat.reply()).toMatchObject({ status: "complete", content: written + rest }),
    { timeout: 5_000 },
  );
  expect(await chat.onScreen()).toBe(written + rest);
});

test("sentences still show as they end", async () => {
  const chat = await ask();
  chat.says(pieces("The coil is dirty. Turn the unit off"));
  await vi.waitFor(async () => expect(await chat.onScreen()).toBe("The coil is dirty."), { timeout: 5_000 });
  chat.finishes();
  await vi.waitFor(async () => expect(await chat.reply()).toMatchObject({ status: "complete" }), { timeout: 5_000 });
});
