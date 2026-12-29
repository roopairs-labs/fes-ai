/// <reference types="vite/client" />
import { generateText, stepCountIs, streamText, tool } from "ai";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import { startChatgpt as startAnswers } from "./chatgpt.fixtures";
import {
  ADDRESS,
  answered,
  apiError,
  badToken,
  brokeOff,
  cutOff,
  gaveUp,
  looks,
  modelEntry,
  said,
  tokens,
} from "./grok.fixtures";
import { grokModel } from "./grokModel";
import { planFetch } from "./request";
import { actionCtx, consoleText, stubPlanEnv } from "./standIn.fixtures";
import type { PlanOwner } from "./tables";
import { sealTokens, unseal } from "./vault";

/* Replies on someone's Grok plan, and what happens when it can't go on. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type Answers = Parameters<typeof startAnswers>[0];
const ANN: PlanOwner = { userId: "ann", provider: "grok" };

let written: () => string;
beforeEach(() => {
  stubPlanEnv();
  vi.stubEnv("FES_AI_PLANS_STAND_IN", "");
  vi.stubEnv("FES_ACCESS_MODE", "public");
  written = consoleText();
});
afterEach(() => {
  const logged = written();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(logged).not.toContain("secret-");
});

async function connected(t: T, accessToken = "secret-access-0") {
  const sealed = await sealTokens(ANN, {
    accessToken,
    refreshToken: "secret-refresh-0",
    expiresAt: Date.now() + 3_600_000,
  });
  await t.run((ctx) =>
    ctx.db.insert("aiPlanConnections", { ...ANN, state: { kind: "connected", ...sealed }, createdAt: Date.now() }),
  );
}
const row = (t: T) => t.run((ctx) => ctx.db.query("aiPlanConnections").first());
const storedRefresh = async (t: T) => {
  const { state } = (await row(t))!;
  return state.kind === "connected" ? await unseal(ANN, "refresh", state.refreshTokenCipher!) : null;
};
const sending = (t: T) => planFetch(actionCtx(t), ANN, ((input, init) => fetch(input, init)) as typeof fetch);
const request = (t: T) => sending(t)("https://api.x.ai/v1/responses", { method: "POST", body: "{}" });

async function reply(answers: Answers, { thinking = false, reasoning = true } = {}) {
  const t = setup();
  await connected(t);
  const asked = startAnswers(answers);
  const model = grokModel({ modelId: "grok-4.7", reasoning, thinking, fetch: sending(t) });
  const sent = () => asked.filter(({ address }) => address === ADDRESS.responses);
  return { t, asked, sent, model };
}

const look = () => {
  const execute = vi.fn(async ({ part }: { part: string }) => `${part} is worn`);
  return { execute, tools: { look: tool({ inputSchema: z.object({ part: z.string() }), execute }) } };
};

describe("a reply on the plan", () => {
  test("streams, says who it's from, keeps nothing there and runs one tool at a time", async () => {
    const { model, sent } = await reply({ [ADDRESS.responses]: said }, { thinking: true });
    const result = streamText({ model, system: "You fix kitchens.", prompt: "What broke?" });
    expect(await result.text).toBe("Check the fan.");
    expect(await result.usage).toMatchObject({ inputTokens: 10, outputTokens: 5 });
    expect(await result.finishReason).toBe("stop");
    const { headers, body } = sent()[0]!;
    expect(headers.get("Authorization")).toBe("Bearer secret-access-0");
    expect(headers.get("User-Agent")).toBe("fes_ai");
    expect(JSON.parse(body)).toMatchObject({
      model: "grok-4.7",
      stream: true,
      store: false,
      parallel_tool_calls: false,
      reasoning: { effort: "medium", summary: "auto" },
      include: ["reasoning.encrypted_content"],
    });
  });

  /* Left out, Grok 4.7 thinks harder than it does with Thinking on, and it
     refuses to be told not to think. */
  test("asks for the least thinking when it's off", async () => {
    const { model, sent } = await reply({ [ADDRESS.responses]: said });
    await streamText({ model, prompt: "What broke?" }).text;
    expect(JSON.parse(sent()[0]!.body).reasoning).toEqual({ effort: "low" });
  });

  test.each([true, false])("says nothing about thinking to a model that doesn't take it (%s)", async (thinking) => {
    const { model, sent } = await reply({ [ADDRESS.responses]: said }, { thinking, reasoning: false });
    await streamText({ model, prompt: "What broke?" }).text;
    expect(JSON.parse(sent()[0]!.body)).not.toHaveProperty("reasoning");
  });

  test("can come in one piece, on the same terms", async () => {
    const { model, sent } = await reply({ [ADDRESS.responses]: answered });
    expect((await generateText({ model, prompt: "What broke?" })).text).toBe("Check the fan.");
    expect(JSON.parse(sent()[0]!.body)).toMatchObject({ store: false, parallel_tool_calls: false });
  });

  test.each<[string, () => Response]>([
    ["words", () => apiError(400, "invalid-argument", "account ann@example.test, token secret-1")],
    ["words where the name should be", () => apiError(400, "account ann@example.test, token secret-1", "No.")],
    ["an odd shape", () => Response.json({ detail: "account ann@example.test, token secret-1" }, { status: 400 })],
    ["plain text", () => new Response("account ann@example.test, token secret-1", { status: 500 })],
    ["an answer nothing can read", () => Response.json({ notice: "account ann@example.test, token secret-1" })],
  ])("a failure with %s tells nothing on", async (_, answer) => {
    const { model } = await reply({ [ADDRESS.responses]: answer });
    const error = await generateText({ model, prompt: "What broke?", maxRetries: 0 }).catch((cause: unknown) => cause);
    const { message, responseBody, responseHeaders } = error as Record<string, unknown>;
    expect(message).toBe("Grok couldn't answer this request.");
    expect(JSON.stringify([responseBody, responseHeaders, String(error)])).not.toMatch(/ann@|secret-/);
  });

  test("runs a tool, and the next request brings the call, its result and the sealed thought", async () => {
    let step = 0;
    const { model, sent } = await reply({ [ADDRESS.responses]: () => (step++ ? said() : looks()) });
    const { execute, tools } = look();
    const result = streamText({ model, prompt: "What broke?", tools, stopWhen: stepCountIs(2) });
    expect(await result.text).toBe("Check the fan.");
    expect(execute.mock.calls.map(([input]) => input)).toEqual([{ part: "fan" }]);
    const second = sent()[1]!.body;
    expect(second).toContain("sealed-thought");
    expect(second).toContain("fan is worn");
    expect(second).toContain("call_1");
  });

  test.each<[string, () => Response]>([
    ["a 401", () => apiError(401, "unauthenticated", "No.")],
    ["a 403 about the token", badToken],
  ])("%s in the middle of a reply is refreshed, and the tool doesn't run again", async (_, refusal) => {
    let step = 0;
    const answers = [looks, refusal, said];
    const { t, model, asked, sent } = await reply({
      [ADDRESS.responses]: () => answers[step++]!(),
      [ADDRESS.token]: () => tokens("1"),
    });
    const { execute, tools } = look();
    const result = streamText({ model, prompt: "What broke?", tools, stopWhen: stepCountIs(2) });
    expect(await result.text).toBe("Check the fan.");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(asked.map(({ address }) => address)).toEqual([
      ADDRESS.responses,
      ADDRESS.responses,
      ADDRESS.token,
      ADDRESS.responses,
    ]);
    expect(sent()[2]!.headers.get("Authorization")).toBe("Bearer secret-access-1");
    expect(await storedRefresh(t)).toBe("secret-refresh-1");
  });

  test("that loses its connection ends the way chat reads as cut short", async () => {
    const { model } = await reply({ [ADDRESS.responses]: cutOff });
    const result = streamText({ model, prompt: "What broke?" });
    expect(await result.text).toBe("Check the fan.");
    expect(await result.finishReason).toBe("other");
    expect(await result.rawFinishReason).toBeUndefined();
  });

  test.each<[string, () => Response, string | undefined]>([
    ["failing", () => gaveUp("server_error"), "server_error"],
    ["failing without a reason", () => gaveUp(), undefined],
    ["an error event", () => brokeOff("personal-team-blocked:spending-limit"), "personal-team-blocked:spending-limit"],
  ])("that the provider ends by %s tells nothing on but the name", async (_, answer, code) => {
    const { model } = await reply({ [ADDRESS.responses]: answer });
    const errors: unknown[] = [];
    const result = streamText({ model, prompt: "What broke?", onError: (event) => void errors.push(event.error) });
    expect(await result.text).toBe("Check the fan.");
    expect(errors).toEqual([{ error: expect.objectContaining({ message: "Grok couldn't answer this request.", code }) }]);
    expect(JSON.stringify(errors)).not.toContain("No.");
  });
});

describe("the token", () => {
  test("a refresh without a new refresh token keeps the old one", async () => {
    const t = setup();
    await connected(t);
    let step = 0;
    startAnswers({
      [ADDRESS.responses]: () => (step++ ? Response.json({}) : badToken()),
      [ADDRESS.token]: () => tokens("1", { refresh_token: undefined }),
    });
    await request(t);
    expect(await storedRefresh(t)).toBe("secret-refresh-0");
  });

  test("refused again when new, the person has to sign in again", async () => {
    const t = setup();
    await connected(t);
    const asked = startAnswers({ [ADDRESS.responses]: badToken, [ADDRESS.token]: () => tokens("1") });
    await expect(request(t)).rejects.toMatchObject({
      problem: "needs_reconnect",
      message: "Sign in to your Grok plan again in Settings > Models.",
    });
    expect(asked).toHaveLength(3);
    expect((await row(t))?.state).toEqual({ kind: "needs_reconnect" });
  });
});

describe("a request the plan can't take", () => {
  const limit = "You have run out of credits or need a Grok subscription.";

  test.each<[string, () => Response]>([
    ["free usage that is used up", () => apiError(429, "subscription:free-usage-exhausted", "All used.")],
    ["a spending limit", () => apiError(402, "personal-team-blocked:spending-limit", limit)],
    ["a spending limit as a 403", () => apiError(403, "personal-team-blocked:spending-limit", limit)],
    ["credits that are gone", () => apiError(429, "Some resource has been exhausted", "You've used all available credits or reached its monthly spending limit.")],
  ])("is told as a limit: %s", async (_, answer) => {
    const t = setup();
    await connected(t);
    const asked = startAnswers({ [ADDRESS.responses]: answer });
    await expect(request(t)).rejects.toMatchObject({
      problem: "limit_reached",
      message: "Your Grok plan has reached its limit.",
    });
    expect(asked).toHaveLength(1);
    expect((await row(t))?.limitedUntil).toBeUndefined();
  });

  test.each<[string, string]>([
    ["seconds", "3600"],
    ["a date", new Date(Date.now() + 3_600_000).toUTCString()],
  ])("shows when the limit ends, given in %s", async (_, after) => {
    const t = setup();
    await connected(t);
    startAnswers({
      [ADDRESS.responses]: () => apiError(429, "subscription:free-usage-exhausted", "All used.", { "Retry-After": after }),
    });
    await expect(request(t)).rejects.toMatchObject({ problem: "limit_reached" });
    const until = (await row(t))!.limitedUntil!;
    expect(Math.abs(until - Date.now() - 3_600_000)).toBeLessThan(5_000);
    expect(await t.withIdentity({ subject: "ann" }).query(api.aiPlans.connections.list, {})).toContainEqual(
      expect.objectContaining({ provider: "grok", limitedUntil: until }),
    );
  });

  test("a plan that doesn't cover this says so", async () => {
    const t = setup();
    await connected(t);
    startAnswers({
      [ADDRESS.responses]: () => apiError(403, "The caller does not have permission", "You do not have an active Grok subscription."),
    });
    await expect(request(t)).rejects.toMatchObject({ problem: "not_included" });
  });

  test("a page instead of an answer is the provider's problem, and keeps the plan", async () => {
    const t = setup();
    await connected(t);
    startAnswers({
      [ADDRESS.responses]: () => new Response("<html>Just a moment", { status: 403, headers: { "Content-Type": "text/html" } }),
    });
    await expect(request(t)).rejects.toMatchObject({ problem: "no_answer" });
    expect((await row(t))?.state.kind).toBe("connected");
  });

  /* A 403 is looked at for a refused token and again for the plan. */
  test.each([
    ["as it comes in", {}],
    ["by its own account", { "content-length": String(64 * 1024 * 1024) }],
  ])("a failure too big to read, %s, is let go of and still ends the request", async (_, size) => {
    const t = setup();
    await connected(t);
    let letGo = false;
    startAnswers({
      [ADDRESS.responses]: () =>
        new Response(
          new ReadableStream({
            pull: (controller) => controller.enqueue(new Uint8Array(1024 * 1024)),
            cancel: () => void (letGo = true),
          }),
          { status: 403, headers: { "content-type": "application/json", ...size } },
        ),
    });
    const response = await request(t);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { message: "Grok couldn't answer this request." } });
    expect(letGo).toBe(true);
  });

  test.each<[string, () => Response]>([
    ["asking too fast", () => apiError(429, "slow_down", "Too many requests.")],
    ["something we sent", () => apiError(400, "invalid-argument", "Model not found.")],
    ["a blocked question", () => apiError(403, "permission-denied", "Content violates usage guidelines.")],
  ])("leaves %s to the model client, without its words", async (_, answer) => {
    const t = setup();
    await connected(t);
    const asked = startAnswers({ [ADDRESS.responses]: answer });
    const response = await request(t);
    expect(response.ok).toBe(false);
    expect(await response.json()).toMatchObject({ error: { message: "Grok couldn't answer this request." } });
    expect(asked).toHaveLength(1);
    expect((await row(t))?.state.kind).toBe("connected");
  });
});

/** The person disconnects and signs in again while xAI is answering. */
async function signInAgain(t: T) {
  await t.withIdentity({ subject: "ann" }).mutation(api.aiPlans.connections.disconnect, { provider: "grok" });
  await connected(t, "secret-access-next");
}

describe("a request that outlives its connection", () => {
  test("doesn't put its limit on the next one", async () => {
    const t = setup();
    await connected(t);
    startAnswers({
      [ADDRESS.responses]: async () => {
        await signInAgain(t);
        return apiError(429, "subscription:free-usage-exhausted", "All used.", { "Retry-After": "3600" });
      },
      [ADDRESS.revoke]: () => Response.json({}),
    });
    await expect(request(t)).rejects.toMatchObject({ problem: "limit_reached" });
    expect((await row(t))?.state.kind).toBe("connected");
    expect((await row(t))?.limitedUntil).toBeUndefined();
  });

  test("isn't sent again under the next one", async () => {
    const t = setup();
    await connected(t);
    const asked = startAnswers({
      [ADDRESS.responses]: async () => {
        await signInAgain(t);
        return badToken();
      },
      [ADDRESS.revoke]: () => Response.json({}),
    });
    await expect(request(t)).rejects.toMatchObject({ problem: "reconnected" });
    expect(asked.filter(({ address }) => address === ADDRESS.responses)).toHaveLength(1);
    expect((await row(t))?.state.kind).toBe("connected");
  });

  test("a reply doesn't go on under the next one either", async () => {
    const t = setup();
    await connected(t);
    const asked = startAnswers({
      [ADDRESS.responses]: () => Response.json({}),
      [ADDRESS.revoke]: () => Response.json({}),
    });
    const send = sending(t);
    const ping = () => send("https://api.x.ai/v1/responses", { method: "POST", body: "{}" });
    await ping();
    await signInAgain(t);
    await expect(ping()).rejects.toMatchObject({ problem: "reconnected" });
    expect(asked.filter(({ address }) => address === ADDRESS.responses)).toHaveLength(1);
  });

  test("doesn't give the next one its models", async () => {
    const t = setup();
    await connected(t);
    startAnswers({
      [ADDRESS.models]: async () => {
        await signInAgain(t);
        return Response.json({ models: [modelEntry("grok-4.3")] });
      },
      [ADDRESS.revoke]: () => Response.json({}),
    });
    await t.action(internal.aiPlans.models.refresh, ANN);
    expect((await row(t))?.models).toBeUndefined();
  });
});

describe("the models a plan can use", () => {
  const refreshModels = (t: T) => t.action(internal.aiPlans.models.refresh, ANN);

  test("are the ones the account lists, newest first, without those that can't use tools", async () => {
    const t = setup();
    await connected(t);
    const asked = startAnswers({
      [ADDRESS.models]: () =>
        Response.json({
          models: [
            modelEntry("grok-4.3", { created: 2, input_modalities: ["text"], capabilities: undefined }),
            modelEntry("grok-4.20-multi-agent"),
            modelEntry("grok-imagine", { output_modalities: ["image"] }),
            modelEntry("grok-4.7-fast", { created: 3 }),
            modelEntry("grok-one-effort", { capabilities: { reasoning_effort: ["medium"] } }),
            modelEntry("../odd"),
            null,
          ],
        }),
    });
    await refreshModels(t);
    expect((await row(t))?.models?.list).toEqual([
      { id: "grok-4.7-fast", name: "Grok 4.7 Fast", vision: true, reasoning: true },
      { id: "grok-4.3", name: "Grok 4.3", vision: false, reasoning: false },
      { id: "grok-one-effort", name: "Grok One Effort", vision: true, reasoning: false },
    ]);
    expect(asked[0]!.headers.get("User-Agent")).toBe("fes_ai");
  });

  test.each<[string, () => Response]>([
    ["the provider is down", () => new Response("down", { status: 503 })],
    ["the plan is at its limit", () => apiError(402, "personal-team-blocked:spending-limit", "No.")],
  ])("stay as they were when %s", async (_, answer) => {
    const t = setup();
    await connected(t);
    startAnswers({ [ADDRESS.models]: () => Response.json({ models: [modelEntry("grok-4.3")] }) });
    await refreshModels(t);
    const before = (await row(t))?.models;
    startAnswers({ [ADDRESS.models]: answer });
    await refreshModels(t);
    expect((await row(t))?.models).toEqual(before);
  });
});
