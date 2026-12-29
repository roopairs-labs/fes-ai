/// <reference types="vite/client" />
import { generateText, stepCountIs, streamText, tool } from "ai";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import { chatgpt, readClaims } from "./chatgpt";
import { accessToken, ADDRESS, modelEntry, refusal, startChatgpt } from "./chatgpt.fixtures";
import { chatgptModel } from "./chatgptModel";
import { planFetch } from "./request";
import { actionCtx, agreed, consoleText, stubPlanEnv } from "./standIn.fixtures";
import type { PlanOwner } from "./tables";
import { sealTokens, unseal } from "./vault";

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
const ANN: PlanOwner = { userId: "ann", provider: "chatgpt" };
const HOUR_MS = 60 * 60_000;

let written: () => string;
beforeEach(() => {
  stubPlanEnv("chatgpt,grok,claude");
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

const deviceCode = JSON.stringify({ id: "secret-device", userCode: "ABCD-12345" });
const poll = (answer: () => Response | Promise<Response>) => {
  startChatgpt({ [ADDRESS.poll]: answer });
  return chatgpt.pollSignIn(deviceCode);
};

describe("a code", () => {
  test("is asked for, and is over after 15 minutes", async () => {
    vi.useFakeTimers({ now: 0 });
    const asked = startChatgpt({
      [ADDRESS.userCode]: () => Response.json({ device_auth_id: "secret-device", user_code: "ABCD-12345", interval: "7" }),
    });
    expect(await chatgpt.startSignIn()).toEqual({
      deviceCode, userCode: "ABCD-12345", verificationUrl: "https://auth.openai.com/codex/device", intervalMs: 7_000, expiresAt: 15 * 60_000,
    });
    expect(Object.keys(JSON.parse(asked[0]!.body))).toEqual(["client_id"]);
  });

  test.each<[string, () => Response]>([
    ["is turned off", () => refusal(404, "not_found")],
    ["is down", () => new Response("down", { status: 503 })],
    ["leaves something out", () => Response.json({ user_code: "ABCD-12345", interval: "5" })],
    ["shows a page", () => new Response("<html>", { headers: { "Content-Type": "text/html" } })],
  ])("isn't given when the sign-in %s", async (_, answer) => {
    startChatgpt({ [ADDRESS.userCode]: answer });
    expect(await chatgpt.startSignIn()).toBeNull();
  });
});

describe("waiting for the person", () => {
  test.each<[string, number, string, string]>([
    ["waiting", 403, "deviceauth_authorization_pending", "waiting"],
    ["waiting under another name", 403, "deviceauth_authorization_unknown", "waiting"],
    ["a code that doesn't exist", 404, "deviceauth_not_found", "expired"],
    ["a code that ran out", 403, "deviceauth_expired", "expired"],
    ["a person who said no", 403, "access_denied", "denied"],
    ["asking too often", 400, "slow_down", "slow_down"],
    ["too many requests", 429, "rate_limited", "slow_down"],
    ["being down", 503, "", "no_answer"],
  ])("tells %s apart by the error's name", async (_, status, code, kind) => {
    expect(await poll(() => refusal(status, code))).toEqual({ kind });
  });

  test("no answer isn't a no", async () => {
    expect(await poll(() => { throw new TypeError("network down"); })).toEqual({ kind: "no_answer" });
  });

  const approve = (tokens: () => Response) => {
    const asked = startChatgpt({
      [ADDRESS.poll]: () => Response.json({ authorization_code: "secret-code", code_challenge: "c", code_verifier: "secret-verifier" }),
      [ADDRESS.token]: tokens,
    });
    return { asked, answer: chatgpt.pollSignIn(deviceCode) };
  };

  test("a yes is exchanged for tokens, with the plan's name", async () => {
    vi.useFakeTimers({ now: 0 });
    const token = accessToken("ann");
    const { asked, answer } = approve(() => Response.json({ access_token: token, refresh_token: "secret-refresh", expires_in: 3600, id_token: "x" }));
    expect(await answer).toEqual({
      kind: "approved", label: "Plus", tokens: { accessToken: token, refreshToken: "secret-refresh", expiresAt: HOUR_MS },
    });
    expect(Object.fromEntries(new URLSearchParams(asked[1]!.body))).toMatchObject({
      grant_type: "authorization_code", code: "secret-code", code_verifier: "secret-verifier", redirect_uri: "https://auth.openai.com/deviceauth/callback",
    });
  });

  test("tokens that name no account connect nothing", async () => {
    const { answer } = approve(() => Response.json({ access_token: "secret-opaque", refresh_token: "secret-refresh", expires_in: 3600 }));
    expect(await answer).toEqual({ kind: "no_answer" });
  });
});

describe("refreshing", () => {
  const refresh = (answer: () => Response) => {
    startChatgpt({ [ADDRESS.token]: answer });
    return chatgpt.refresh("secret-refresh");
  };

  test("gives new tokens, whose own end counts when the answer names none", async () => {
    vi.useFakeTimers({ now: 0 });
    const token = accessToken("ann", { exp: 7200 });
    expect(await refresh(() => Response.json({ access_token: token, refresh_token: "secret-next" }))).toEqual({
      kind: "refreshed", tokens: { accessToken: token, refreshToken: "secret-next", expiresAt: 7_200_000 },
    });
  });

  test.each<[string, () => Response, string]>([
    ["expired", () => refusal(400, "refresh_token_expired"), "refused"],
    ["used twice", () => refusal(400, "refresh_token_reused"), "refused"],
    ["revoked", () => refusal(400, "refresh_token_invalidated"), "refused"],
    ["refused in the standard way", () => Response.json({ error: "invalid_grant" }, { status: 400 }), "refused"],
    ["refused without a name", () => new Response("", { status: 401 }), "refused"],
    ["held up by a limit", () => refusal(429, "rate_limited"), "no_answer"],
    ["met by an outage", () => new Response("down", { status: 502 }), "no_answer"],
  ])("%s", async (_, answer, kind) => {
    expect(await refresh(answer)).toEqual({ kind });
  });
});

test("a revoke names what it's for, and only a yes is a yes", async () => {
  let status = 200;
  const asked = startChatgpt({ [ADDRESS.revoke]: () => new Response(null, { status }) });
  expect(await chatgpt.revoke!("secret-refresh", "refresh")).toBe(true);
  expect(JSON.parse(asked[0]!.body)).toMatchObject({ token: "secret-refresh", token_type_hint: "refresh_token", client_id: expect.any(String) });
  status = 503;
  expect(await chatgpt.revoke!("secret-access", "access")).toBe(false);
  expect(JSON.parse(asked[1]!.body)).toEqual({ token: "secret-access", token_type_hint: "access_token" });
});

test("reads a token's claims, and nothing from what isn't one", () => {
  expect(readClaims(accessToken("ann", { exp: 5 }))).toEqual({ accountId: "account-ann", plan: "plus", expiresAt: 5_000 });
  for (const other of ["", "opaque", "a.b.c"]) expect(readClaims(other).accountId).toBeUndefined();
});

async function connected(t: T, token = accessToken("ann")) {
  const sealed = await sealTokens(ANN, { accessToken: token, refreshToken: "secret-refresh", expiresAt: Date.now() + HOUR_MS });
  await t.run((ctx) => ctx.db.insert("aiPlanConnections", { ...ANN, state: { kind: "connected", ...sealed }, createdAt: Date.now() }));
}
const row = (t: T) => t.run((ctx) => ctx.db.query("aiPlanConnections").first());
const sending = (t: T) => planFetch(actionCtx(t), ANN, ((input, init) => fetch(input, init)) as typeof fetch);
const RESPONSES = "https://chatgpt.com/backend-api/codex/responses";
const newTokens = (tag: string) => () => Response.json({ access_token: accessToken(tag), refresh_token: "secret-next", expires_in: 3600 });

describe("a model request", () => {
  test("carries the token, the account and our own name", async () => {
    const t = setup();
    await connected(t);
    const asked = startChatgpt({ [ADDRESS.responses]: () => Response.json({}) });
    await sending(t)(RESPONSES, { method: "POST", body: "{}" });
    const { headers } = asked[0]!;
    expect(headers.get("Authorization")).toBe(`Bearer ${accessToken("ann")}`);
    expect(headers.get("chatgpt-account-id")).toBe("account-ann");
    expect(headers.get("originator")).toBe("fes_ai");
  });

  test("a refused token is refreshed, and the request sent once more", async () => {
    const t = setup();
    await connected(t);
    const asked = startChatgpt({
      [ADDRESS.responses]: ({ headers }) => (headers.get("chatgpt-account-id") === "account-new" ? Response.json({ ok: true }) : refusal(401, "token_expired")),
      [ADDRESS.token]: newTokens("new"),
    });
    const response = await sending(t)(RESPONSES, { method: "POST", body: "{}" });
    expect(await response.json()).toEqual({ ok: true });
    expect(asked.map(({ address }) => address)).toEqual([ADDRESS.responses, ADDRESS.token, ADDRESS.responses]);
    expect(asked[2]!.body).toBe("{}");
  });

  test("a refresh that brings no new refresh token keeps the last one", async () => {
    const t = setup();
    await connected(t);
    startChatgpt({
      [ADDRESS.responses]: ({ headers }) => (headers.get("chatgpt-account-id") === "account-new" ? Response.json({ ok: true }) : refusal(401, "token_expired")),
      [ADDRESS.token]: () => Response.json({ access_token: accessToken("new"), expires_in: 3600 }),
    });
    await sending(t)(RESPONSES, { method: "POST", body: "{}" });
    const state = (await row(t))?.state;
    if (state?.kind !== "connected") throw new Error("The plan should still be connected.");
    expect(await unseal(ANN, "refresh", state.refreshTokenCipher!)).toBe("secret-refresh");
  });

  test("refused again with a new token, the person has to sign in again", async () => {
    const t = setup();
    await connected(t);
    const asked = startChatgpt({ [ADDRESS.responses]: () => refusal(401, "token_expired"), [ADDRESS.token]: newTokens("new") });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "needs_reconnect" });
    expect(asked).toHaveLength(3);
    expect((await row(t))?.state).toEqual({ kind: "needs_reconnect" });
  });

  test("a refused token whose refresh gets no answer isn't used again, and stays connected", async () => {
    const t = setup();
    await connected(t);
    const asked = startChatgpt({ [ADDRESS.responses]: () => refusal(401, "token_expired"), [ADDRESS.token]: () => new Response("", { status: 503 }) });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "no_answer" });
    expect(asked).toHaveLength(2);
    expect((await row(t))?.state.kind).toBe("connected");
  });

  test("a limit is told, with when it ends", async () => {
    const t = setup();
    await connected(t);
    const until = Math.floor(Date.now() / 1000) + 3600;
    startChatgpt({
      [ADDRESS.responses]: () => Response.json({ error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "plus", resets_at: until } }, { status: 429 }),
    });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "limit_reached", message: "Your ChatGPT plan has reached its limit." });
    expect((await row(t))?.limitedUntil).toBe(until * 1000);
    expect(await t.withIdentity({ subject: "ann" }).query(api.aiPlans.connections.list, {})).toContainEqual(expect.objectContaining({ limitedUntil: until * 1000 }));
  });

  test.each([undefined, 1, 4_000_000_000])("a limit that ends at %s leaves no time to show", async (resets_at) => {
    const t = setup();
    await connected(t);
    startChatgpt({ [ADDRESS.responses]: () => Response.json({ error: { type: "usage_limit_reached", resets_at } }, { status: 429 }) });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "limit_reached" });
    expect((await row(t))?.limitedUntil).toBeUndefined();
  });

  test("a plan without this says so", async () => {
    const t = setup();
    await connected(t);
    startChatgpt({ [ADDRESS.responses]: () => Response.json({ error: { type: "usage_not_included" } }, { status: 429 }) });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "not_included" });
  });

  test("a page instead of an answer is the provider's problem, and keeps the plan", async () => {
    const t = setup();
    await connected(t);
    startChatgpt({ [ADDRESS.responses]: () => new Response("<html>Just a moment", { status: 403, headers: { "Content-Type": "text/html; charset=UTF-8" } }) });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "no_answer" });
    expect((await row(t))?.state.kind).toBe("connected");
  });

  test("any other failure is left to the model client, by its name and without its words", async () => {
    const t = setup();
    await connected(t);
    startChatgpt({ [ADDRESS.responses]: () => refusal(400, "context_length_exceeded") });
    const response = await sending(t)(RESPONSES);
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "context_length_exceeded" } });
    expect(JSON.stringify(body)).not.toContain("No.");
  });

  test.each<[string, () => Response]>([
    ["words where the name should be", () => refusal(400, "account ann@example.test, token secret-1")],
    ["an odd shape", () => Response.json({ detail: "account ann@example.test, token secret-1" }, { status: 400 })],
    ["plain text", () => new Response("account ann@example.test, token secret-1", { status: 500 })],
  ])("a failure with %s tells nothing on", async (_, answer) => {
    const t = setup();
    await connected(t);
    startChatgpt({ [ADDRESS.responses]: answer });
    const model = chatgptModel({ modelId: "gpt-big", reasoning: true, thinking: false, fetch: sending(t) });
    const error = await generateText({ model, prompt: "What broke?", maxRetries: 0 }).catch((cause: unknown) => cause);
    const { message, responseBody, responseHeaders } = error as Record<string, unknown>;
    expect(message).toBe("ChatGPT couldn't answer this request.");
    expect(JSON.stringify([responseBody, responseHeaders, String(error)])).not.toMatch(/ann@|secret-/);
  });
});

/** The person disconnects and signs in again while the provider is answering. */
async function signInAgain(t: T) {
  await t.withIdentity({ subject: "ann" }).mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
  await connected(t, accessToken("next"));
}

/* On a cloned body these would wait for the other copy to be let go. */
test.each([
  ["as it comes in", {}],
  ["by its own account", { "content-length": String(64 * 1024 * 1024) }],
])("a failure too big to read, %s, is let go of and still ends the request", async (_, size) => {
  const t = setup();
  await connected(t);
  let letGo = false;
  startChatgpt({
    [ADDRESS.responses]: () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.enqueue(new Uint8Array(1024 * 1024)),
          cancel: () => void (letGo = true),
        }),
        { status: 500, headers: { "content-type": "application/json", ...size } },
      ),
  });
  const response = await sending(t)(RESPONSES);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: { message: "ChatGPT couldn't answer this request." } });
  expect(letGo).toBe(true);
});

describe("a request that outlives its connection", () => {
  test("doesn't put its limit on the next one", async () => {
    const t = setup();
    await connected(t);
    startChatgpt({
      [ADDRESS.responses]: async () => {
        await signInAgain(t);
        return Response.json({ error: { type: "usage_limit_reached", resets_at: Math.floor(Date.now() / 1000) + 3600 } }, { status: 429 });
      },
    });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "limit_reached" });
    expect((await row(t))?.state.kind).toBe("connected");
    expect((await row(t))?.limitedUntil).toBeUndefined();
  });

  test("isn't sent again under the next one", async () => {
    const t = setup();
    await connected(t);
    const asked = startChatgpt({
      [ADDRESS.responses]: async () => {
        await signInAgain(t);
        return refusal(401, "token_revoked");
      },
    });
    await expect(sending(t)(RESPONSES)).rejects.toMatchObject({ problem: "reconnected" });
    const requests = asked.filter(({ address }) => address === ADDRESS.responses);
    expect(requests.map(({ headers }) => headers.get("chatgpt-account-id"))).toEqual(["account-ann"]);
    expect((await row(t))?.state.kind).toBe("connected");
  });

  test("a reply doesn't go on under the next one either", async () => {
    const t = setup();
    await connected(t);
    const asked = startChatgpt({ [ADDRESS.responses]: () => Response.json({}) });
    const send = sending(t);
    await send(RESPONSES);
    await signInAgain(t);
    await expect(send(RESPONSES)).rejects.toMatchObject({ problem: "reconnected" });
    expect(asked.filter(({ address }) => address === ADDRESS.responses)).toHaveLength(1);
  });

  test("doesn't give the next one its models", async () => {
    const t = setup();
    await connected(t);
    startChatgpt({
      [ADDRESS.models]: async () => {
        await signInAgain(t);
        return Response.json({ models: [modelEntry("gpt-old")] });
      },
    });
    await t.action(internal.aiPlans.models.refresh, ANN);
    expect((await row(t))?.models).toBeUndefined();
  });
});

describe("the models a plan can use", () => {
  const refreshModels = (t: T) => t.action(internal.aiPlans.models.refresh, ANN);

  test("are kept with the connection, best first, without the hidden ones", async () => {
    const t = setup();
    await connected(t);
    startChatgpt({
      [ADDRESS.models]: () => Response.json({ models: [
        modelEntry("gpt-small", { priority: 9, input_modalities: ["text"], supported_reasoning_levels: [] }),
        modelEntry("gpt-hidden", { visibility: "hide" }),
        modelEntry("gpt-big"),
        modelEntry("../odd"),
        null,
      ] }),
    });
    await refreshModels(t);
    expect((await row(t))?.models?.list).toEqual([
      { id: "gpt-big", name: "GPT-BIG", vision: true, reasoning: true },
      { id: "gpt-small", name: "GPT-SMALL", vision: false, reasoning: false },
    ]);
  });

  test("the last list stays when there is no answer", async () => {
    const t = setup();
    await connected(t);
    const answers = { [ADDRESS.models]: () => Response.json({ models: [modelEntry("gpt-big")] }) };
    startChatgpt(answers);
    await refreshModels(t);
    const before = (await row(t))?.models;
    answers[ADDRESS.models] = () => new Response("down", { status: 503 });
    startChatgpt(answers);
    await refreshModels(t);
    expect((await row(t))?.models).toEqual(before);
  });
});

const sse = (...events: Record<string, unknown>[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } });
const said = [
  { type: "response.created", response: { id: "resp_1", created_at: 1, model: "gpt-big", service_tier: null } },
  { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } },
  { type: "response.output_text.delta", item_id: "msg_1", delta: "Check " },
  { type: "response.output_text.delta", item_id: "msg_1", delta: "the fan." },
  { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1" } },
];
const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "look" };
const looks = [
  { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", encrypted_content: null } },
  { type: "response.output_item.done", output_index: 0, item: { type: "reasoning", id: "rs_1", encrypted_content: "sealed-thought" } },
  { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } },
  { type: "response.output_item.done", output_index: 1, item: { ...call, arguments: '{"part":"fan"}', status: "completed" } },
];
const completed = { type: "response.completed", response: { incomplete_details: null, usage: { input_tokens: 10, output_tokens: 5 }, service_tier: null } };

describe("a reply on the plan", () => {
  const ask = async (t: T, answer: () => Response, thinking = false) => {
    await connected(t);
    const asked = startChatgpt({ [ADDRESS.responses]: answer });
    const model = chatgptModel({ modelId: "gpt-big", reasoning: true, thinking, fetch: sending(t) });
    return { asked, model, body: () => JSON.parse(asked[0]!.body) as Record<string, unknown> };
  };

  test("streams, keeps nothing at the provider and runs one tool at a time", async () => {
    const { model, body } = await ask(setup(), () => sse(...said, completed), true);
    const result = streamText({ model, system: "You fix kitchens.", prompt: "What broke?", maxOutputTokens: 500 });
    expect(await result.text).toBe("Check the fan.");
    expect(await result.usage).toMatchObject({ inputTokens: 10, outputTokens: 5 });
    expect(body()).toMatchObject({
      model: "gpt-big", stream: true, store: false, parallel_tool_calls: false,
      reasoning: { effort: "medium", summary: "auto" }, include: ["reasoning.encrypted_content"],
    });
    expect(body()).not.toHaveProperty("max_output_tokens");
  });

  test("an answer in one piece comes from the stream too", async () => {
    const { model, body } = await ask(setup(), () => sse(...said, completed));
    const { text, usage } = await generateText({ model, prompt: "What broke?", maxOutputTokens: 500 });
    expect(text).toBe("Check the fan.");
    expect(usage).toMatchObject({ inputTokens: 10, outputTokens: 5 });
    expect(body()).toMatchObject({ stream: true });
    expect(body()).not.toHaveProperty("reasoning.effort");
  });

  test("a tool runs for an answer in one piece, and the next request brings the sealed thought back", async () => {
    let step = 0;
    const { model, asked } = await ask(setup(), () => (step++ ? sse(...said, completed) : sse(said[0]!, ...looks, completed)), true);
    const execute = vi.fn(async ({ part }: { part: string }) => `${part} is worn`);
    const look = tool({ inputSchema: z.object({ part: z.string() }), execute });
    const { text } = await generateText({ model, prompt: "What broke?", tools: { look }, stopWhen: stepCountIs(2) });
    expect(text).toBe("Check the fan.");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![0]).toEqual({ part: "fan" });
    expect(asked[1]!.body).toContain("sealed-thought");
    expect(asked[1]!.body).toContain("fan is worn");
  });

  const failed = { type: "response.failed", sequence_number: 9, response: { error: { code: "server_error", message: "secret-1 of ann@example.test" } } };

  test.each([
    ["before", () => sse(said[0]!, failed)],
    ["after", () => sse(...said, failed)],
  ])("a stream that fails %s the first word tells nothing on but the name", async (_, answer) => {
    const { model } = await ask(setup(), answer);
    let all = "";
    try {
      const { stream } = await model.doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "What broke?" }] }] });
      const reader = stream.getReader();
      for (let next = await reader.read(); !next.done; next = await reader.read()) all += JSON.stringify(next.value);
    } catch (error) {
      const { message, responseBody } = error as { message: string; responseBody: string };
      all = message + responseBody;
    }
    expect(all).toContain("ChatGPT couldn't answer this request.");
    expect(all).toContain("server_error");
    expect(all).not.toMatch(/ann@|secret-1/);
  });

  test("a limit comes through as a limit", async () => {
    const { model } = await ask(setup(), () => Response.json({ error: { type: "usage_limit_reached" } }, { status: 429 }));
    await expect(generateText({ model, prompt: "What broke?" })).rejects.toMatchObject({ problem: "limit_reached" });
  });
});

describe("which provider answers", () => {
  const names = async (t: T) => (await t.withIdentity({ subject: "ann" }).query(api.aiPlans.connections.list, {})).map((plan) => plan.provider);

  test("only ChatGPT and Grok have a way in so far", async () => {
    expect(await names(setup())).toEqual(["chatgpt", "grok"]);
  });

  test("a stand-in with an address that isn't local turns everything off, and asks nobody", async () => {
    vi.stubEnv("FES_AI_PLANS_STAND_IN", "https://example.com");
    const t = setup();
    startChatgpt({});
    expect(await names(t)).toEqual([]);
    await expect(t.withIdentity({ subject: "ann" }).action(api.aiPlans.signIn.connect, agreed("chatgpt"))).rejects.toThrow("turned off for now");
    expect(fetch).not.toHaveBeenCalled();
  });
});
