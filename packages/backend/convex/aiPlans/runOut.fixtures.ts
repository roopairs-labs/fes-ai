import { convexTest } from "convex-test";
import { vi } from "vitest";

import { api } from "../_generated/api";
import { as, KEYS, keysOf } from "../modelKeys/ownKeys.fixtures";
import schema from "../schema";
import { accessToken } from "./chatgpt.fixtures";
import { randomKeyB64, STAND_IN_URL, stubPlanEnv } from "./standIn.fixtures";
import type { AiPlanProvider, ConnectionProvider } from "./tables";
import { sealTokens } from "./vault";

/* Someone with plans and keys of their own, and made-up providers that answer,
   or run out, as a test tells them to. */

export const ANN = "ann";
export const SHARED_KEY = "sk-or-" + "test-shared";
export const CHATGPT = "chatgpt:gpt-5.5";
export const GROK = "grok:grok-4";
export const SLUG = "openai/gpt-5.4";

export async function setup() {
  // Loaded here, not at the top: Bun's tests import every file in convex/, and
  // both of these need Vite.
  const { default: streaming } = await import("@convex-dev/persistent-text-streaming/test");
  const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
  streaming.register(t);
  return t;
}
export type T = Awaited<ReturnType<typeof setup>>;

export const PLAN_MODELS: Partial<Record<AiPlanProvider, string[]>> = {
  chatgpt: ["gpt-5.5"],
  grok: ["grok-4"],
};

export function stubRunOutEnv() {
  stubPlanEnv("chatgpt,grok");
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", randomKeyB64());
  vi.stubEnv("FES_OWN_KEYS", "openai,anthropic");
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
}

/* ---- what providers answer -------------------------------------------- */

const events = (all: Record<string, unknown>[]) =>
  new Response(all.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const RESPONSE = { id: "resp_1", created_at: 1, model: "m", status: "completed" };
const MESSAGE = { type: "message", id: "item", role: "assistant", content: [] };
const textDelta = (delta: string) => ({
  type: "response.output_text.delta", item_id: "item", output_index: 0, content_index: 0, delta,
});
const opened = (item: Record<string, unknown>) => [
  { type: "response.created", response: RESPONSE },
  { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress" } },
];
const closed = (item: Record<string, unknown>) => [
  { type: "response.output_item.done", output_index: 0, item: { ...item, status: "completed" } },
  { type: "response.completed", response: { ...RESPONSE, usage: { input_tokens: 20, output_tokens: 10 } } },
];
const failed = (code: string) => ({
  type: "response.failed", sequence_number: 9, response: { error: { code, message: "Theirs." } },
});

export const ANSWERS = {
  text: (said: string) => events([...opened(MESSAGE), textDelta(said), ...closed(MESSAGE)]),
  limit: () =>
    Response.json(
      { error: { type: "usage_limit_reached", resets_at: Math.floor(Date.now() / 1000) + 3600 } },
      { status: 429 },
    ),
  unpaid: () =>
    Response.json({ error: { type: "insufficient_quota", code: "insufficient_quota", message: "Theirs." } }, { status: 429 }),
  afterText: () => events([...opened(MESSAGE), textDelta("The first part. And "), failed("usage_limit_reached")]),
  afterThinking: () => {
    const thought = { type: "reasoning", id: "rs_1", summary: [] };
    return events([
      ...opened(thought),
      { type: "response.reasoning_summary_part.added", item_id: "rs_1", output_index: 0, summary_index: 0, part: { type: "summary_text", text: "" } },
      { type: "response.reasoning_summary_text.delta", item_id: "rs_1", output_index: 0, summary_index: 0, delta: "Hmm." },
      failed("usage_limit_reached"),
    ]);
  },
  tool: () => {
    const call = {
      type: "function_call", id: "item", call_id: "call_1", name: "calculate",
      arguments: JSON.stringify({ expression: "38 + 4" }),
    };
    return events([...opened(call), ...closed(call)]);
  },
  refused: (status: number, type: string) => () =>
    Response.json({ error: { type, code: type, message: "Theirs." } }, { status }),
};

function openRouterStream(said: string) {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: said }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, cost: 0.001 } },
  ];
  return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

export type Who = "chatgpt" | "grok" | "openai" | "openrouter";
export const said = (who: Who) => `Answered by ${who}.`;

export type Asked = { who: Who; model: string; key: string };

/** Every provider, answering with its own name until a test says otherwise.
 *  `asked` keeps the replies that were asked for, in order. */
export function startProviders(billing?: (request: Request) => Promise<Response>) {
  const asked: Asked[] = [];
  const answers: Partial<Record<Who, (nth: number) => Response | Promise<Response>>> = {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const { origin, host, pathname } = new URL(request.url);
    if (host === "api.useautumn.com" && billing) return await billing(request);
    if (pathname === "/v1/models" && host === "api.openai.com") return Response.json({ data: [] });
    if (host === "openrouter.ai" && !pathname.endsWith("/chat/completions")) {
      return Response.json({ data: { label: "a-key" } });
    }
    const body = request.method === "POST" ? await request.text() : "";
    const who: Who | null =
      origin === STAND_IN_URL
        ? (pathname.split("/")[1] as Who)
        : host === "api.openai.com" ? "openai" : host === "openrouter.ai" ? "openrouter" : null;
    /* Titles and other side jobs are not what these tests watch. */
    if (!who || !body.includes('"stream":true')) return Response.json({ error: { message: "No." } }, { status: 400 });
    const key = (request.headers.get("authorization") ?? "").replace("Bearer ", "");
    asked.push({ who, model: (JSON.parse(body) as { model: string }).model, key });
    const answer = answers[who];
    if (answer) return await answer(asked.filter((one) => one.who === who).length);
    return who === "openrouter" ? openRouterStream(said(who)) : ANSWERS.text(said(who));
  });
  return { asked, answers, who: () => asked.map((one) => one.who) };
}

/* ---- what Ann has ------------------------------------------------------ */

export async function connect(t: T, provider: AiPlanProvider, models = PLAN_MODELS[provider]!) {
  const sealed = await sealTokens({ userId: ANN, provider }, {
    accessToken: accessToken(ANN), refreshToken: "secret-refresh", expiresAt: Date.now() + 86_400_000,
  });
  await t.run((ctx) =>
    ctx.db.insert("aiPlanConnections", {
      userId: ANN,
      provider,
      state: { kind: "connected", ...sealed },
      models: {
        list: models.map((id) => ({ id, name: id, vision: true, reasoning: true })),
        checkedAt: Date.now(),
      },
      createdAt: 0,
    }),
  );
}

export const saveKey = (t: T, provider: "openai" | "openrouter") => keysOf(t, ANN, provider).save(KEYS[provider]);

export const listModel = (t: T, slug = SLUG, createdAt = 0) =>
  t.run((ctx) =>
    ctx.db.insert("models", {
      slug, displayName: slug, company: "OpenAI", modelName: slug, enabled: true, createdAt, updatedAt: 0,
      capabilities: {
        reasoning: true, tools: true, vision: true, files: true, audio: false, imageOutput: false,
        contextLength: 200_000,
      },
    }),
  );

export const choose = (t: T, choice: "ask" | "next" | "credits") =>
  as(t, ANN).mutation(api.aiPlans.runOut.choose, { choice });

export const inOrder = (t: T, ...order: ConnectionProvider[]) =>
  as(t, ANN).mutation(api.aiPlans.order.save, { order });

/* ---- chatting ---------------------------------------------------------- */

export const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

export async function send(t: T, model = CHATGPT, { thinking = false } = {}) {
  const sent = await as(t, ANN).mutation(api.messages.sendUserMessage, {
    content: "why is the walk-in warm",
    options: { model, thinking, search: false },
  });
  return sent;
}

export const replies = async (t: T) =>
  (await t.run((ctx) => ctx.db.query("messages").collect())).filter(({ role }) => role === "assistant");

/** Sends, lets everything run, and returns the reply. */
export async function ask(t: T, model = CHATGPT, options?: { thinking?: boolean }) {
  const { assistantId } = await send(t, model, options);
  await settle(t);
  return (await replies(t)).find(({ _id }) => _id === assistantId)!;
}
