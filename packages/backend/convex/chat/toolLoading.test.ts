/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* A tool shows that it's loading from the moment the model starts to call it
   until it has answered. Some models send the whole call in one piece. The tool
   can then answer before the reply has read that it was called, and its loading
   state must not be added after that: it would stay until the reply ends. */

// Save after every piece the model sends, and let each save take a moment, as it does on Convex.
vi.mock("../streamFlush", () => ({ streamFlushIntervalMs: () => 0 }));
const { aMoment } = vi.hoisted(() => {
  const wait = globalThis.setTimeout;
  return { aMoment: () => new Promise((resolve) => wait(resolve, 20)) };
});
vi.mock("../inference/mutationQueue", async (importOriginal) => {
  const { createMutationQueue } = await importOriginal<typeof import("../inference/mutationQueue")>();
  return {
    createMutationQueue: (ctx: Parameters<typeof createMutationQueue>[0]) =>
      createMutationQueue({
        runMutation: async (...args) => {
          await aMoment();
          return await ctx.runMutation(...args);
        },
      }),
  };
});

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", tokenIdentifier: "test|bob" };
const KEY = "sk-or-" + "test-key";

type Delta = { content: string } | { tool_calls: unknown[] };
const event = (choice: object) =>
  `data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [{ index: 0, ...choice }] })}\n\n`;
const said = (delta: Delta) => event({ delta: { role: "assistant", ...delta }, finish_reason: null });
const ended = (reason: "stop" | "tool_calls") => `${event({ delta: {}, finish_reason: reason })}data: [DONE]\n\n`;
const sse = (body: BodyInit) => new Response(body, { headers: { "content-type": "text/event-stream" } });

type Call = { tool: string; input: object };

/** The weather service. It knows Fremont and no other place. */
async function weather({ pathname, searchParams }: URL) {
  if (pathname !== "/v1/search") return Response.json({ timezone: "America/Los_Angeles", current: { temperature_2m: 64 } });
  const name = searchParams.get("name");
  if (name === slowPlace) for (let i = 0; i < 10; i++) await aMoment();
  return Response.json({ results: name === "Fremont" ? [{ name, latitude: 37.55, longitude: -121.99 }] : [] });
}
let slowPlace = "";

/** Sends a message whose reply calls each tool in one piece and then keeps
 *  writing. Reads what the reply shows while it writes. */
async function whileItWrites(...calls: Call[]) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const bob = t.withIdentity(BOB);
  const reply = async () => (await t.run((ctx) => ctx.db.query("messages").collect())).find(({ role }) => role === "assistant");
  let shown: { kind: string; loading: boolean }[] = [];
  let finish = () => {};
  const written = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith("/key")) return Response.json({ data: { label: "test" } });
    if (String(url).endsWith("/images")) await written;
    if (String(url).startsWith("https://api.exa.ai/")) return new Response("Try later.", { status: 503 });
    if (String(url).includes("open-meteo.com/")) return await weather(new URL(String(url)));
    const request = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean; messages?: { role: string }[] };
    if (!request.stream) {
      return Response.json({
        id: "gen-1",
        object: "chat.completion",
        created: 1,
        model: "test/model",
        choices: [{ index: 0, message: { role: "assistant", content: "Cooler" }, finish_reason: "stop" }],
      });
    }
    if (!request.messages?.some(({ role }) => role === "tool")) {
      const sent = calls.map(({ tool, input }, index) => {
        const call = { name: tool, arguments: JSON.stringify(input) };
        return said({ tool_calls: [{ index, id: `call_${index}`, type: "function", function: call }] });
      });
      return sse(said({ content: "Let me see. " }) + sent.join("") + ended("tool_calls"));
    }
    const encoder = new TextEncoder();
    return sse(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode(said({ content: "Here it is." })));
          await vi.waitFor(async () => {
            const { streamId } = (await reply())!;
            expect((await bob.query(api.messages.getStreamBody, { streamId: streamId as never })).text).toContain("Here it is.");
          });
          shown = ((await reply())?.phases ?? []).map((phase) => ({ kind: phase.kind, loading: phase.pending === true }));
          controller.enqueue(encoder.encode(ended("stop")));
          controller.close();
          finish();
        },
      }),
    );
  });
  // Pictures need a paid plan or the person's own key.
  await bob.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: KEY });
  await bob.mutation(api.messages.sendUserMessage, {
    content: "How big is it?",
    options: { model: "Fast", thinking: false, search: true },
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
  expect(await reply()).toMatchObject({ status: "complete" });
  return shown;
}

beforeEach(() => {
  slowPlace = "";
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
  vi.stubEnv("EXA_API_KEY", "test-key");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  { tool: "calculate", input: { expression: "12 * 12" }, kind: "calc" },
  { tool: "searchChatHistory", input: { query: "cooler" }, kind: "history" },
  { tool: "askUserQuestion", input: { questions: [{ question: "Gas or electric?", type: "text" }] }, kind: "question" },
])("$tool stops loading once it has answered", async ({ kind, ...call }) => {
  expect(await whileItWrites(call)).toEqual([{ kind, loading: false }]);
});

test.each([
  { tool: "calculate", input: {}, why: "its input is refused" },
  { tool: "searchChatHistory", input: {}, why: "its input is refused" },
  { tool: "askUserQuestion", input: {}, why: "its input is refused" },
  { tool: "answerQuestion", input: { query: "walk-in sizes" }, why: "the search fails" },
  { tool: "getWeather", input: { location: "Nowhere" }, why: "there's no such place" },
])("$tool stops loading when $why", async (call) => {
  expect(await whileItWrites(call)).toEqual([]);
});

test("a refused call leaves the next one its own card", async () => {
  const refused = { tool: "calculate", input: { expression: 12 } };
  const fine = { tool: "calculate", input: { expression: "12 * 12" } };
  expect(await whileItWrites(refused, fine)).toEqual([{ kind: "calc", loading: false }]);
  expect(await whileItWrites(fine, refused)).toEqual([{ kind: "calc", loading: false }]);
});

test.each(["Fremont", "Nowhere"])("of two places at once, only the one that's found has a card when %s answers last", async (last) => {
  slowPlace = last;
  const [found, unknown] = ["Fremont", "Nowhere"].map((location) => ({ tool: "getWeather", input: { location } }));
  expect(await whileItWrites(found, unknown)).toEqual([{ kind: "weather", loading: false }]);
  expect(await whileItWrites(unknown, found)).toEqual([{ kind: "weather", loading: false }]);
});

test("a picture has one card while it's being made", async () => {
  const call = { tool: "generateImage", input: { prompt: "a walk-in cooler" } };
  expect(await whileItWrites(call)).toEqual([{ kind: "image", loading: true }]);
});
