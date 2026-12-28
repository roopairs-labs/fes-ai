/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { flushBraintrust } from "../braintrust";
import { MODEL_IDS } from "../inference/billing";
import schema from "../schema";

/* What locked and incognito chats tell the vendors that watch us: Braintrust
   (traces), PostHog (analytics) and Axiom (timings). All three are switched on
   with made-up keys, and a fake network writes down what each one receives.
   An ordinary chat goes first, to show the words would be caught. */

vi.hoisted(() => {
  // The senders read their keys as they load, so these come before any import.
  Object.assign(process.env, {
    BRAINTRUST_API_KEY: "made-up",
    POSTHOG_PROJECT_TOKEN: "made-up",
    AXIOM_TOKEN: "made-up",
    AXIOM_DATASET: "made-up",
  });
});

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
// Fake, split so the secret scan doesn't read it as a real key.
const KEY = "sk-or-" + "test-0001";
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const ASKED = "our walk-in at 94538 is warm";
const EDITED = "our reach-in at 94539 is warm";
const ANSWERED = "Check the condenser coil first.";
// Without the period, as a chat named after the answer has it.
const NAMED = ANSWERED.replace(/\.$/, "");
const LOOKED_UP = "compressor invoices";
const PLACE = "Fremont";
/** The key of Open-Meteo's paid plan, which goes in the link. */
const WEATHER_KEY = "made-up-weather-key";
const WORDS = [ASKED, EDITED, NAMED, LOOKED_UP, PLACE, PIXEL];

const LOCK = { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };

const POSTHOG = "us.i.posthog.com";
const BRAINTRUST = "api.braintrust.dev";

/** Enough of Braintrust's answers for it to go on and send a trace. */
const BRAINTRUST_SETUP = {
  org_info: [{ id: "org", name: "org", api_url: `https://${BRAINTRUST}`, proxy_url: `https://${BRAINTRUST}` }],
  project: { id: "project", name: "FES AI" },
  signedUrl: `https://${BRAINTRUST}/upload`,
  headers: {},
};

const FORECAST = {
  timezone: "America/Los_Angeles",
  current: {
    time: "2026-12-27T09:00",
    temperature_2m: 12,
    relative_humidity_2m: 60,
    apparent_temperature: 11,
    is_day: 1,
    precipitation: 0,
    weather_code: 1,
    wind_speed_10m: 5,
  },
  hourly: { time: ["2026-12-27T09:00"], temperature_2m: [12], weather_code: [1] },
  daily: { time: ["2026-12-27"], weather_code: [1], temperature_2m_max: [15], temperature_2m_min: [7] },
};

type ModelRequest = {
  stream?: boolean;
  prompt?: string;
  messages?: { role: string; content?: unknown }[];
  tools?: { function: { name: string; parameters: Schema } }[];
};
type Schema = { type?: string; enum?: unknown[]; properties?: Record<string, Schema>; items?: Schema };
type Answer = (request: ModelRequest) => Response | Promise<Response>;

const completion = { id: "gen-1", created: 1, model: "test/model" };
const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, cost: 0.001 };

function streamed(delta: Record<string, unknown>, finishReason: string): Response {
  const chunks = [
    { index: 0, delta: { role: "assistant", ...delta }, finish_reason: null },
    { index: 0, delta: {}, finish_reason: finishReason },
  ].map((choice, i) => ({
    ...completion,
    object: "chat.completion.chunk",
    choices: [choice],
    ...(i === 1 ? { usage } : {}),
  }));
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const written = (content: string) =>
  Response.json({
    ...completion,
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage,
  });

const refused = () => Response.json({ error: { code: 400, message: "Bad request." } }, { status: 400 });
/** Part of a reply in a shape the SDK can't read. Its error quotes what came. */
const garbled = () => streamed({ content: [ANSWERED] }, "stop");
/** OpenRouter passing on a provider's own error, which quotes the request. */
const quotedBack = () =>
  Response.json(
    { error: { code: 400, message: "Provider returned error", metadata: { raw: `Can't use "${ASKED}"` } } },
    { status: 400 },
  );

/** A reply that breaks off partway, with the provider's reason. */
function cutOff(): Response {
  const chunks = [
    { choices: [{ index: 0, delta: { role: "assistant", content: ANSWERED }, finish_reason: null }] },
    { choices: [], error: { code: 502, message: "Provider disconnected" } },
  ].map((chunk) => `data: ${JSON.stringify({ ...completion, object: "chat.completion.chunk", ...chunk })}\n\n`);
  return new Response(chunks.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

const toolCalls = (calls: [name: string, input: unknown][]) =>
  streamed(
    {
      tool_calls: calls.map(([name, input], index) => ({
        index,
        id: `call_${index}`,
        type: "function",
        function: { name, arguments: JSON.stringify(input) },
      })),
    },
    "tool_calls",
  );

const answers: Answer = ({ stream }) => (stream ? streamed({ content: ANSWERED }, "stop") : written(ANSWERED));

/** Calls these tools first, then answers. A list can call the same tool twice. */
const uses =
  (calls: Record<string, unknown> | [name: string, input: unknown][]): Answer =>
  (request) =>
    request.stream && !request.messages?.some(({ role }) => role === "tool")
      ? toolCalls(Array.isArray(calls) ? calls : Object.entries(calls))
      : answers(request);

const usesTools = uses({
  suggestIntegrations: { query: LOOKED_UP },
  searchChatHistory: { query: LOOKED_UP },
  getWeather: { location: PLACE },
});

/* One network for the whole file, because Braintrust's client keeps the first
   `fetch` it finds. The model, the key check and the weather service answer;
   everyone else is written down in `sent`. */
let answer: Answer = answers;
let asked: ModelRequest[] = [];
let sent: { host: string; body: string }[] = [];
let weatherLinks: string[] = [];
let weatherIsDown = false;
/** The server's log, with every field of a logged error written out. */
let logged: string[] = [];

async function network(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { hostname, pathname } = new URL(input instanceof Request ? input.url : String(input));
  const body = String(init?.body ?? "");
  if (hostname === "openrouter.ai") {
    if (pathname.endsWith("/key")) return Response.json({ data: { label: "test" } });
    const request = JSON.parse(body) as ModelRequest;
    asked.push(request);
    return answer(request);
  }
  if (hostname.endsWith("api.open-meteo.com")) {
    weatherLinks.push(String(input));
    if (weatherIsDown) throw new TypeError(`error sending request for url (${String(input)})`);
    if (hostname.endsWith("geocoding-api.open-meteo.com")) {
      return Response.json({ results: [{ name: PLACE, latitude: 37.5, longitude: -121.9 }] });
    }
    return Response.json(FORECAST);
  }
  sent.push({ host: hostname, body });
  return Response.json(BRAINTRUST_SETUP);
}

const holdsWords = (text: string) => WORDS.some((word) => text.includes(word));
/** Which vendors were sent something with the chat's words in it. */
const toldWords = () => [
  ...new Set(sent.filter(({ body }) => holdsWords(body)).map(({ host }) => host)),
];
const posthogEvents = () =>
  sent
    .filter(({ host }) => host === POSTHOG)
    .map(({ body }) => JSON.parse(body) as { event: string; properties: Record<string, unknown> });

/** Bob, with his own OpenRouter key: a locked chat and the picture model need one. */
async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const bob = t.withIdentity(BOB);
  await bob.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: KEY });
  return { t, bob };
}
type T = Awaited<ReturnType<typeof setup>>["t"];

/** Runs every scheduled function, moving the fake clock when one waits on it. */
const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

/** One message and everything it sets off, in a new chat. */
async function chat({ incognito, model = "Fast" }: { incognito: boolean; model?: string }) {
  const { t, bob } = await setup();
  const ids = await bob.mutation(api.messages.sendUserMessage, {
    content: ASKED,
    incognito,
    options: { model, thinking: false, search: false },
  });
  await settle(t);
  return {
    ...ids,
    t,
    bob,
    reply: await t.run((ctx) => ctx.db.get(ids.assistantId)),
    // Convex keeps a finished job, arguments included, for days.
    jobs: () => t.run(async (ctx) => JSON.stringify(await ctx.db.system.query("_scheduled_functions").collect())),
  };
}

// Load the turns' module graph once, before the fake clock starts.
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/lockedInference.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", network);
  answer = answers;
  asked = [];
  sent = [];
  weatherLinks = [];
  weatherIsDown = false;
  logged = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      // How convex-test reports a job that threw. Convex logs that error's words
      // and keeps them on the job, but none of its other fields.
      const jobFailed = String(args[0]).startsWith("Error when running scheduled function");
      logged.push(args.map((arg) => (jobFailed ? String(arg) : `${String(arg)} ${JSON.stringify(arg)}`)).join(" "));
    });
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("an ordinary chat is traced and measured, words included", async () => {
  answer = usesTools;
  const { reply, jobs } = await chat({ incognito: false });

  expect(reply).toMatchObject({ status: "complete", content: ANSWERED });
  expect(toldWords().sort()).toEqual([BRAINTRUST, POSTHOG]);
  expect(posthogEvents().map(({ event }) => event)).toEqual(
    expect.arrayContaining(["weather_fetched", "chat_history_searched", "integrations_suggested"]),
  );
  expect(holdsWords(await jobs())).toBe(true);
});

test.each([
  { name: "answers", down: false },
  { name: "is down", down: true },
])("the weather key goes to the weather service and nowhere else when it $name", async ({ down }) => {
  vi.stubEnv("OPEN_METEO_API_KEY", WEATHER_KEY);
  weatherIsDown = down;
  answer = usesTools;
  const { t, reply, jobs } = await chat({ incognito: false });

  expect(reply).toMatchObject({ status: "complete", content: ANSWERED });
  expect(weatherLinks.length).toBeGreaterThan(0);
  for (const link of weatherLinks) {
    expect(link).toMatch(/^https:\/\/customer-/);
    expect(link).toContain(WEATHER_KEY);
  }
  const saved = await t.run((ctx) => ctx.db.query("messages").collect());
  expect(toldWords().sort()).toEqual([BRAINTRUST, POSTHOG]);
  expect(JSON.stringify([asked, sent, logged, saved, await jobs()])).not.toContain(WEATHER_KEY);
});

test("an ordinary chat's pictures each land on their own card and are measured, and the log says why one failed", async () => {
  const [poster, label] = [`A poster: ${ASKED}`, `A label: ${ASKED}`];
  const asksForTwo = uses([
    ["generateImage", { prompt: poster }],
    ["generateImage", { prompt: label }],
  ]);
  // Only a picture request has no messages.
  answer = (request) => {
    if (request.messages) return asksForTwo(request);
    return request.prompt === poster ? Response.json({ data: [{ b64_json: PIXEL }] }) : quotedBack();
  };
  const { reply } = await chat({ incognito: false });

  const cards = reply?.phases?.filter(({ kind }) => kind === "image");
  expect(cards).toHaveLength(2);
  expect(cards).toContainEqual(expect.objectContaining({ prompt: poster, ok: true }));
  expect(cards).toContainEqual(expect.objectContaining({ prompt: label, ok: false }));
  expect(posthogEvents().filter(({ event }) => event === "image_generated")).toHaveLength(2);
  expect(logged.filter((line) => line.startsWith("paintImage failed") && holdsWords(line))).toHaveLength(1);
});

test("an ordinary chat's words, its name included, stay out of the server log", async () => {
  // The job that names a new chat uses the deployment's key.
  vi.stubEnv("OPENROUTER_API_KEY", KEY);
  const { t, threadId } = await chat({ incognito: false });

  expect(await t.run((ctx) => ctx.db.get(threadId))).toMatchObject({ title: NAMED });
  expect(logged.filter((line) => line.startsWith("Thread title generation finished."))).toHaveLength(1);
  expect(logged.filter(holdsWords)).toEqual([]);
});

test("a new name that arrives after the chat was locked isn't reported", async () => {
  const { t, bob, threadId } = await chat({ incognito: false });
  let release = () => {};
  const locked = new Promise<void>((resolve) => {
    release = resolve;
  });
  answer = async () => {
    await locked;
    return written(ANSWERED);
  };
  asked = [];
  sent = [];

  await bob.mutation(api.threads.regenerateTitle, { threadId });
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  const rows = await t.run((ctx) => ctx.db.query("messages").collect());
  await bob.mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: LOCK,
    lockedTitle: "wlk1.aXY.c2VhbGVk",
    bodies: rows.map((row) => ({ messageId: row._id, content: "wlk1.aXY.c2VhbGVk", updatedAt: row.updatedAt })),
  });
  release();
  await settle(t);

  expect(posthogEvents()).toEqual([]);
  expect(logged.filter(holdsWords)).toEqual([]);
});

describe("an incognito chat reports its tokens, cost and timings, and nothing it was about", () => {
  test.each([
    { name: "a reply that uses tools", answer: usesTools, status: "complete" },
    {
      name: "a reply that comes back empty and is asked for again",
      answer: (request: ModelRequest) => (request.stream ? streamed({}, "stop") : answers(request)),
      status: "complete",
    },
    {
      name: "a reply that calls a tool the wrong way",
      answer: uses({ calculate: { expression: [LOOKED_UP] } }),
      status: "complete",
    },
    { name: "a reply that calls a tool it made up", answer: uses({ [LOOKED_UP]: {} }), status: "complete" },
    {
      name: "a reply that comes back empty, then fails",
      answer: (request: ModelRequest) => (request.stream ? streamed({}, "stop") : quotedBack()),
      status: "complete",
    },
    { name: "a reply that fails", answer: quotedBack, status: "error" },
    { name: "a reply that can't be read", answer: garbled, status: "error" },
    {
      name: "a picture",
      model: "Image",
      answer: () => Response.json({ data: [{ b64_json: PIXEL }], usage: { cost: 0.01 } }),
      status: "complete",
    },
    { name: "a picture that fails", model: "Image", answer: quotedBack, status: "error" },
  ])("$name", async ({ answer: turnAnswer, model, status }) => {
    answer = turnAnswer;
    const { reply, jobs } = await chat({ model, incognito: true });

    expect(reply?.status).toBe(status);
    expect(toldWords()).toEqual([]);
    expect(holdsWords(await jobs())).toBe(false);
    expect(logged.filter(holdsWords)).toEqual([]);
    expect(sent.map(({ host }) => host)).not.toContain(BRAINTRUST);

    const events = posthogEvents();
    expect(events.map(({ event }) => event).sort()).toEqual([
      "$ai_generation",
      "backend_performance",
      "first_chat_sent",
    ]);
    const generation = events.find(({ event }) => event === "$ai_generation")!.properties;
    expect(generation).not.toHaveProperty("$ai_input");
    expect(generation).not.toHaveProperty("$ai_output_choices");
    if (status === "complete") expect(generation.$ai_total_cost_usd).toBeGreaterThan(0);
  });

  test.each([
    {
      name: "painted",
      paint: () => Response.json({ data: [{ b64_json: PIXEL }], usage: { cost: 0.01 } }),
      card: { count: 1 },
    },
    { name: "refused", paint: quotedBack, card: { error: expect.any(String) } },
  ])("a picture asked for in the middle of a reply, $name", async ({ paint, card }) => {
    const asksForOne = uses({ generateImage: { prompt: `A poster: ${ASKED}` } });
    // Only a picture request has no messages.
    answer = (request) => (request.messages ? asksForOne(request) : paint());
    const { reply, jobs } = await chat({ incognito: true });

    expect(reply?.phases).toContainEqual(expect.objectContaining({ kind: "image", ...card }));
    expect(toldWords()).toEqual([]);
    expect(holdsWords(await jobs())).toBe(false);
    expect(logged.filter(holdsWords)).toEqual([]);
    expect(posthogEvents().map(({ event }) => event)).not.toContain("image_generated");
  });

  test("editing its first message doesn't get it named", async () => {
    const { t, bob, jobs, threadId, userMessageId } = await chat({ incognito: true });
    asked = [];

    await bob.mutation(api.messages.updateUserMessage, { threadId, messageId: userMessageId, content: EDITED });
    await settle(t);

    expect(asked).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(threadId))).toMatchObject({
      title: "Incognito chat",
      titleStatus: "ready",
    });
    expect(toldWords()).toEqual([]);
    expect(holdsWords(await jobs())).toBe(false);
  });

  test("asking for a summary of it is refused", async () => {
    const { t, bob, threadId } = await chat({ incognito: true });
    asked = [];

    const refused = "You cannot compact an incognito chat.";
    await expect(bob.action(api.compaction.compactThread, { threadId })).rejects.toThrow(refused);
    await expect(t.mutation(internal.compaction.markCompacting, { threadId, customerId: "bob" })).rejects.toThrow(refused);
    await settle(t);
    expect(asked).toEqual([]);
  });
});

/* A tool that saves what the model wrote checks the types first
   (inference/checkedSchema.ts), so the model hears what to put right. */
test("no tool hands the database something it refuses", async () => {
  const REFUSED = "Validator error";
  answer = uses({
    createDocument: { title: "Quote", content: "One walk-in." },
    createInlineHtml: { title: "Quote", html: "<p>One walk-in.</p>" },
  });
  const { t, bob, threadId, assistantId } = await chat({ incognito: true });
  await expect(
    t.mutation(internal.inference.finalizeLastPendingCalc, { assistantId, expression: [LOOKED_UP] } as never),
  ).rejects.toThrow(REFUSED);

  const real = await t.run(async (ctx) => {
    const now = Date.now();
    const app = { name: "Work Orders", url: "https://orders.example.com/mcp", enabled: true };
    await ctx.db.insert("mcpServers", { ...app, userId: "bob", createdAt: now, updatedAt: now });
    return {
      documentId: (await ctx.db.query("documents").first())!._id,
      htmlId: (await ctx.db.query("htmlArtifacts").first())!._id,
      integration: app.name,
      arguments: "{}",
      // Whatever a binding names is asked for before anything is saved.
      bindings: [],
    } as Record<string, unknown>;
  });
  const right = ({ type, enum: choices, properties = {}, items = {} }: Schema): unknown => {
    if (type === "object") {
      return Object.fromEntries(Object.entries(properties).map(([name, field]) => [name, real[name] ?? right(field)]));
    }
    if (type === "array") return [right(items)];
    return choices?.[0] ?? (type === "string" ? "x" : type === "boolean" ? true : 1);
  };
  /** The right input, over and over, each time with one thing wrong: a value of the wrong
   *  type, text where an id or a listed choice belongs, or a field the tool doesn't have. */
  const wrong = (schema: Schema): unknown[] => {
    const { type, properties = {}, items = {} } = schema;
    const inside =
      type === "object"
        ? [
            { ...(right(schema) as object), [LOOKED_UP]: LOOKED_UP },
            ...Object.entries(properties).flatMap(([name, field]) =>
              wrong(field).map((value) => ({ ...(right(schema) as object), [name]: value })),
            ),
          ]
        : type === "array"
          ? wrong(items).map((value) => [value])
          : [];
    return [...(type === "string" ? [[LOOKED_UP]] : []), LOOKED_UP, ...inside];
  };

  const called = new Set<string>();
  answer = (request) => {
    if (!request.stream || request.messages?.at(-1)?.role === "tool") return answers(request);
    const calls = request.tools!.flatMap(({ function: { name, parameters } }) =>
      wrong(parameters).map((input): [string, unknown] => [name, input]),
    );
    for (const [name] of calls) called.add(name);
    return toolCalls(calls);
  };
  const next = await bob.mutation(api.messages.sendUserMessage, {
    threadId,
    content: ASKED,
    options: { model: "Fast", thinking: false, search: false },
  });
  await settle(t);

  expect([...called]).toEqual(expect.arrayContaining(["calculate", "editDocument", "createReactArtifact", "mcp_call_tool"]));
  const heard = asked
    .findLast(({ messages }) => messages?.some(({ role }) => role === "tool"))!
    .messages!.filter(({ role }) => role === "tool")
    .map(({ content }) => String(content));
  expect(heard.length).toBeGreaterThan(called.size);
  expect(heard.filter((result) => result.includes(REFUSED))).toEqual([]);
  expect(logged.filter(holdsWords)).toEqual([]);
  expect(await t.run((ctx) => ctx.db.get(next.assistantId))).toMatchObject({ status: "complete", content: ANSWERED });
});

describe("a locked reply", () => {
  /** A locked chat with a reply under way, and what its tab sends for it. */
  async function lockedReply() {
    vi.useRealTimers();
    const { t, bob } = await setup();
    const now = Date.now();
    const ids = await t.run(async (ctx) => {
      await ctx.db.insert("zeroRetentionModels", { slugs: [MODEL_IDS.Fast], updatedAt: now });
      const threadId = await ctx.db.insert("threads", {
        userId: "bob",
        title: "Locked chat",
        titleStatus: "ready",
        createdAt: now,
        updatedAt: now,
        lock: LOCK,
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
        lockedAttemptId: "attempt-1",
      });
      return { threadId, assistantId };
    });
    const response = await bob.fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...ids,
        attemptId: "attempt-1",
        model: "Fast",
        thinking: false,
        messages: [{ role: "user", content: ASKED, images: [`data:image/png;base64,${PIXEL}`] }],
      }),
    });
    const lines = (await response.text()).split("\n").filter(Boolean);
    // The books settle after the body closes; then anything held back goes out.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flushBraintrust();
    return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  test("reaches no vendor but the model", async () => {
    expect(await lockedReply()).toMatchObject([{ t: "delta", v: ANSWERED }, { t: "done" }]);
    expect(sent).toEqual([]);
    expect(logged.filter(holdsWords)).toEqual([]);
  });

  test("that breaks off partway says why, and its log entry has the provider's status", async () => {
    answer = cutOff;
    expect(await lockedReply()).toMatchObject([
      { t: "delta", v: ANSWERED },
      { t: "error", message: "Provider disconnected" },
    ]);
    expect(logged.filter((line) => line.startsWith("locked_turn_failed"))).toEqual([
      expect.stringContaining('"statusCode":502'),
    ]);
  });

  test.each([
    { name: "the provider turns it down", answer: quotedBack },
    { name: "the reply can't be read", answer: garbled },
  ])("ends with an error when $name, and logs none of its words", async ({ answer: turnAnswer }) => {
    answer = turnAnswer;
    expect(await lockedReply()).toMatchObject([{ t: "error" }]);
    expect(sent).toEqual([]);
    expect(logged.filter((line) => line.startsWith("locked_turn_failed"))).toHaveLength(1);
    expect(logged.filter(holdsWords)).toEqual([]);
  });
});

describe("a reply that makes its chat long enough for a summary", () => {
  test.each([
    { name: "gets one started in an ordinary chat", kind: {}, scheduled: true },
    { name: "doesn't in a chat that was locked since", kind: { lock: LOCK }, scheduled: false },
    { name: "doesn't in an incognito chat", kind: { incognito: true }, scheduled: false },
  ])("$name", async ({ kind, scheduled }) => {
    const { t } = await setup();
    const at = { createdAt: Date.now(), updatedAt: Date.now() };
    const threadId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("threads", { userId: "bob", title: "Walk-in", titleStatus: "ready", ...at, ...kind });
      await ctx.db.insert("messages", { threadId: id, userId: "bob", role: "user", content: ASKED.repeat(20_000), ...at });
      return id;
    });

    const started = await t.mutation(internal.compaction.maybeScheduleCompaction, { threadId, customerId: "bob" });

    expect(started).toEqual({ scheduled });
    const thread = await t.run((ctx) => ctx.db.get(threadId));
    expect(thread?.compactionStatus).toBe(scheduled ? "compacting" : undefined);
  });
});
