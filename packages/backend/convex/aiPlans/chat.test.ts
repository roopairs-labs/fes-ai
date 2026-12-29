/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { resolvePlanTurn } from "./chat";
import { accessToken, ADDRESS, modelEntry, refusal } from "./chatgpt.fixtures";
import { parsePlanModel, planModelName } from "./modelNames";
import { planSentinel, readPlanSentinel, type PlanProblem } from "./problems";
import { actionCtx, stubPlanEnv } from "./standIn.fixtures";
import type { AiPlanProvider } from "./tables";
import { sealTokens } from "./vault";

/* A whole reply on someone's own ChatGPT plan, answered by a made-up OpenAI.
   Nothing else may answer in the plan's place. */

const modules = import.meta.glob("/convex/**/*.ts");
const MODEL = "chatgpt:gpt-5.5";
const ANSWER = "Check the condenser fan.";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });

const events = (all: Record<string, unknown>[]) =>
  new Response(all.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

function streamed(item: Record<string, unknown>, deltas: Record<string, unknown>[] = []) {
  const response = { id: "resp_1", created_at: 1, model: "m", status: "completed" };
  return events([
    { type: "response.created", response },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress" } },
    ...deltas,
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { ...response, usage: { input_tokens: 20, output_tokens: 10 } } },
  ]);
}

const says = () =>
  streamed({ type: "message", id: "item", role: "assistant", status: "completed", content: [] }, [
    { type: "response.output_text.delta", item_id: "item", output_index: 0, content_index: 0, delta: ANSWER },
  ]);
const calculates = () =>
  streamed({
    type: "function_call", id: "item", call_id: "call_1", name: "calculate", status: "completed",
    arguments: JSON.stringify({ expression: "38 + 4" }),
  });

type Asked = { address: string; token: string; body: string };

/** OpenAI, answering chats with `answer`. Keeps every request that could be a
 *  reply, wherever it went. */
function startWorld(answer: (nth: number) => Response | Promise<Response> = says) {
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { host, pathname } = new URL(String(input));
    const address = host + pathname;
    const body = String(init?.body ?? "");
    const token = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    if (address === ADDRESS.models) return Response.json({ models: [modelEntry("gpt-5.5")] });
    if (address === ADDRESS.token) {
      return Response.json({ access_token: accessToken("new"), refresh_token: "secret-refresh-new" });
    }
    // Titles and other side jobs go to OpenRouter in one piece.
    if (address !== ADDRESS.responses && !body.includes('"stream":true')) return refusal(400, "not_expected");
    asked.push({ address, token, body });
    if (address !== ADDRESS.responses) return refusal(400, "not_expected");
    return await answer(asked.length);
  });
  return asked;
}

async function connect(t: T, userId: string, { provider = "chatgpt" as AiPlanProvider, lifetimeMs = 3_600_000 } = {}) {
  const sealed = await sealTokens({ userId, provider }, {
    accessToken: accessToken(userId), refreshToken: "secret-refresh", expiresAt: Date.now() + lifetimeMs,
  });
  await t.run((ctx) =>
    ctx.db.insert("aiPlanConnections", {
      userId, provider, state: { kind: "connected", ...sealed }, createdAt: 0,
      models: { list: [{ id: "gpt-5.5", name: "GPT-5.5", vision: true, reasoning: true }], checkedAt: Date.now() },
    }),
  );
}

const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

async function ask(t: T, model = MODEL, userId = "ann") {
  const { assistantId } = await as(t, userId).mutation(api.messages.sendUserMessage, {
    content: "why is the walk-in warm",
    options: { model, thinking: false, search: false },
  });
  await settle(t);
  return await t.run((ctx) => ctx.db.get(assistantId));
}

const problem = (what: PlanProblem) => ({ status: "error", content: planSentinel("chatgpt", what) });

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  stubPlanEnv("chatgpt");
  vi.stubEnv("FES_AI_PLANS_STAND_IN", "");
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-shared");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a reply on someone's own plan", () => {
  test("is answered by the plan, and costs nothing here", async () => {
    const t = setup();
    const asked = startWorld();
    await connect(t, "ann");
    const reply = await ask(t);

    expect(reply).toMatchObject({ status: "complete", content: ANSWER, model: MODEL });
    expect(asked.map(({ address, token }) => ({ address, token }))).toEqual([
      { address: ADDRESS.responses, token: accessToken("ann") },
    ]);
    expect(JSON.parse(asked[0]!.body)).toMatchObject({ model: "gpt-5.5", store: false, stream: true });
    expect(reply?.usageCost ?? 0).toBe(0);
    expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toEqual([]);
  });

  test("runs our tools", async () => {
    const t = setup();
    const asked = startWorld((nth) => (nth === 1 ? calculates() : says()));
    await connect(t, "ann");
    const reply = await ask(t);

    expect(reply).toMatchObject({ status: "complete", content: ANSWER });
    expect(reply?.phases).toEqual([expect.objectContaining({ kind: "calc", result: "42" })]);
    expect(asked).toHaveLength(2);
  });

  test("gets a new token when the old one is running out", async () => {
    const t = setup();
    const asked = startWorld();
    await connect(t, "ann", { lifetimeMs: 1_000 });
    expect(await ask(t)).toMatchObject({ status: "complete" });
    expect(asked.map(({ token }) => token)).toEqual([accessToken("new")]);
  });

  test("never uses another person's plan", async () => {
    const t = setup();
    const asked = startWorld();
    await connect(t, "ann");
    expect(await ask(t, MODEL, "bob")).toMatchObject(problem("not_connected"));
    expect(asked).toEqual([]);
  });

  test("stops with the next step once the plan is disconnected", async () => {
    const t = setup();
    const asked = startWorld(async () => {
      await as(t, "ann").mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
      return calculates();
    });
    await connect(t, "ann");
    const reply = await ask(t);

    expect(reply).toMatchObject(problem("not_connected"));
    expect(reply?.phases).toEqual([expect.objectContaining({ kind: "calc", result: "42" })]);
    expect(asked).toHaveLength(1);
    expect(await ask(t)).toMatchObject(problem("not_connected"));
  });
});

test("a plan connected after the reply was set up isn't used for it", async () => {
  const t = setup();
  const asked = startWorld();
  await connect(t, "ann");
  const turn = await resolvePlanTurn(actionCtx(t), { userId: "ann", model: MODEL, thinking: false });
  if (!turn?.ok) throw new Error("The plan should be usable.");
  await as(t, "ann").mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
  await connect(t, "ann");

  const model = turn.buildPlanModel({ provider: "chatgpt", fetch });
  const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }];
  await expect(model.doStream({ prompt })).rejects.toMatchObject({ problem: "reconnected" });
  expect(asked).toEqual([]);
  expect(await ask(t)).toMatchObject({ status: "complete", content: ANSWER });
});

describe("a plan that can't answer says why, and nothing else answers", () => {
  const until = 1_900_000_000;

  test("limit reached, with when it ends kept for Settings", async () => {
    const t = setup();
    vi.setSystemTime(until * 1000 - 3_600_000);
    const asked = startWorld(() =>
      Response.json({ error: { type: "usage_limit_reached", resets_at: until, message: "No." } }, { status: 429 }),
    );
    await connect(t, "ann");
    expect(await ask(t)).toMatchObject(problem("limit_reached"));
    expect(await as(t, "ann").query(api.aiPlans.connections.list)).toMatchObject([{ limitedUntil: until * 1000 }]);
    expect(asked.map(({ address }) => address)).toEqual([ADDRESS.responses]);
  });

  test.each([
    ["the limit comes up partway through", "usage_limit_reached", "limit_reached"],
    ["the plan turns out not to cover it", "usage_not_included", "not_included"],
  ] as const)("%s", async (_, code, what) => {
    const t = setup();
    startWorld(() =>
      events([
        { type: "response.created", response: { id: "resp_1", created_at: 1, model: "m" } },
        { type: "response.failed", sequence_number: 1, response: { error: { code, message: "No." } } },
      ]),
    );
    await connect(t, "ann");
    expect(await ask(t)).toMatchObject(problem(what));
  });

  test("the sign-in is over", async () => {
    const t = setup();
    startWorld(() => refusal(401, "token_revoked"));
    await connect(t, "ann");
    expect(await ask(t)).toMatchObject(problem("needs_reconnect"));
    expect(await as(t, "ann").query(api.aiPlans.connections.list)).toMatchObject([{ status: "needs_reconnect" }]);
  });

  test("a page comes back where an answer should be", async () => {
    const t = setup();
    startWorld(() => new Response("<html>Just a moment</html>", { status: 403, headers: { "content-type": "text/html" } }));
    await connect(t, "ann");
    expect(await ask(t)).toMatchObject(problem("no_answer"));
  });

  test("switched off, or a model it doesn't have", async () => {
    const t = setup();
    const asked = startWorld();
    await connect(t, "ann");
    expect(await ask(t, "chatgpt:gpt-9")).toMatchObject(problem("not_included"));
    expect(await ask(t, "grok:grok-4")).toMatchObject({ content: planSentinel("grok", "off") });
    vi.stubEnv("FES_AI_PLANS", "");
    expect(await ask(t)).toMatchObject(problem("off"));
    expect(asked).toEqual([]);
  });
});

describe("a failed plan reply moves to FES AI only when they press for it", () => {
  const OPENROUTER = "openrouter.ai/api/v1/chat/completions";
  const limited = () =>
    Response.json({ error: { type: "usage_limit_reached", message: "No." } }, { status: 429 });

  /** A reply that hit the plan's limit, and what gets asked after that. */
  async function limitedReply() {
    const t = setup();
    const asked = startWorld(limited);
    await connect(t, "ann");
    const reply = (await ask(t))!;
    expect(reply).toMatchObject(problem("limit_reached"));
    /* As it is once the plan has got some words out. */
    await t.run((ctx) => ctx.db.patch(reply._id, { personalUsageSource: "plan" }));
    asked.length = 0;
    const again = async (args: { onDefaultModel?: "Auto" | "Fast" } = {}, who = "ann") => {
      await as(t, who).mutation(api.messages.resetAssistantMessage, {
        threadId: reply.threadId,
        messageId: reply._id,
        ...args,
      });
      await settle(t);
    };
    const now = () => t.run(async (ctx) => ({
      reply: (await ctx.db.get(reply._id))!,
      thread: (await ctx.db.get(reply.threadId))!,
    }));
    const addresses = () => [...new Set(asked.map(({ address }) => address))];
    return { again, now, addresses };
  }

  test("trying again stays on the plan", async () => {
    const { again, now, addresses } = await limitedReply();
    await again();
    expect(addresses()).toEqual([ADDRESS.responses]);
    expect((await now()).reply).toMatchObject({ model: MODEL, ...problem("limit_reached") });
  });

  test("pressing it sends the reply once to the default model and never to the plan", async () => {
    const { again, now, addresses } = await limitedReply();
    await again({ onDefaultModel: "Auto" });
    expect(addresses()).toEqual([OPENROUTER]);
    const { reply, thread } = await now();
    expect(reply.model).toBe("Auto");
    expect(reply.personalUsageSource).toBeUndefined();
    expect(thread.model).toBe("Auto");
  });

  test("another person can't press it", async () => {
    const { again, now, addresses } = await limitedReply();
    await expect(again({ onDefaultModel: "Auto" }, "bob")).rejects.toThrow();
    expect(addresses()).toEqual([]);
    expect((await now()).reply.model).toBe(MODEL);
  });

  test("a reply that did not fail is not sent again", async () => {
    const t = setup();
    const asked = startWorld();
    await connect(t, "ann");
    const reply = (await ask(t))!;
    await as(t, "ann").mutation(api.messages.resetAssistantMessage, {
      threadId: reply.threadId,
      messageId: reply._id,
      onDefaultModel: "Auto",
    });
    await settle(t);
    expect(asked.map(({ address }) => address)).toEqual([ADDRESS.responses]);
    expect(await t.run((ctx) => ctx.db.get(reply._id))).toMatchObject({ content: ANSWER, model: MODEL });
  });
});

test("names of plan models are never mistaken for others", () => {
  expect(parsePlanModel(planModelName({ provider: "grok", modelId: "grok-4.5" }))).toEqual({ provider: "grok", modelId: "grok-4.5" });
  for (const other of ["Auto", "openai/gpt-5.4", "openai/gpt-oss-120b:free", "gemini:pro", "chatgpt:", "chatgpt:a/b", "constructor:x", undefined]) {
    expect(parsePlanModel(other)).toBeNull();
  }
});

test("only a problem we know is read back from a reply", () => {
  expect(readPlanSentinel(planSentinel("claude", "limit_reached"))).toEqual({ provider: "claude", problem: "limit_reached" });
  for (const other of ["hello", "__AI_PLAN__:", "__AI_PLAN__:toString:chatgpt", "__AI_PLAN__:off:gemini"]) {
    expect(readPlanSentinel(other)).toBeNull();
  }
});
