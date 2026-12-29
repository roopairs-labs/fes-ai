/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import {
  ADDRESS,
  apiError,
  badToken,
  brokeOff,
  calculates,
  cutOff,
  gaveUp,
  modelEntry,
  said,
  tokens,
} from "./grok.fixtures";
import { planSentinel } from "./problems";
import { stubPlanEnv } from "./standIn.fixtures";
import { sealTokens } from "./vault";

/* A whole reply on someone's own Grok plan, answered by a made-up xAI. */

const modules = import.meta.glob("/convex/**/*.ts");
const MODEL = "grok:grok-4.7";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const as = (t: T) =>
  t.withIdentity({ subject: "ann", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|ann" });

/** xAI, answering replies with `answers` in turn, the last one from then on. */
function startWorld(...answers: (() => Response)[]) {
  const asked: { address: string; token: string }[] = [];
  let replies = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { host, pathname } = new URL(String(input));
    const address = host + pathname;
    const token = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    if (address === ADDRESS.models) return Response.json({ models: [modelEntry("grok-4.7")] });
    if (address === ADDRESS.token) return tokens("1");
    // Titles and other side jobs go to OpenRouter in one piece.
    if (address !== ADDRESS.responses && !String(init?.body).includes('"stream":true')) {
      return apiError(400, "not_expected", "No.");
    }
    asked.push({ address, token });
    if (address !== ADDRESS.responses) return apiError(400, "not_expected", "No.");
    return answers[Math.min(replies++, answers.length - 1)]!();
  });
  return asked;
}

async function ask(t: T) {
  const owner = { userId: "ann", provider: "grok" as const };
  const sealed = await sealTokens(owner, {
    accessToken: "secret-access-0",
    refreshToken: "secret-refresh-0",
    expiresAt: Date.now() + 3_600_000,
  });
  await t.run((ctx) =>
    ctx.db.insert("aiPlanConnections", {
      ...owner,
      state: { kind: "connected", ...sealed },
      createdAt: 0,
      models: { list: [{ id: "grok-4.7", name: "Grok 4.7", vision: true, reasoning: true }], checkedAt: Date.now() },
    }),
  );
  const { assistantId } = await as(t).mutation(api.messages.sendUserMessage, {
    content: "why is the walk-in warm",
    options: { model: MODEL, thinking: false, search: false },
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
  return await t.run((ctx) => ctx.db.get(assistantId));
}

const failed = (content: string) => ({ status: "error", content });

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  stubPlanEnv("grok");
  vi.stubEnv("FES_AI_PLANS_STAND_IN", "");
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-shared");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a reply on someone's Grok plan", () => {
  test("is answered by the plan, runs our tools and costs nothing here", async () => {
    const t = setup();
    const asked = startWorld(calculates, said);
    const reply = await ask(t);

    expect(reply).toMatchObject({ status: "complete", content: "Check the fan.", model: MODEL });
    expect(reply?.phases).toEqual([expect.objectContaining({ kind: "calc", result: "42" })]);
    const turn = { address: ADDRESS.responses, token: "secret-access-0" };
    expect(asked).toEqual([turn, turn]);
    expect(reply?.usageCost ?? 0).toBe(0);
    expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toEqual([]);
  });

  test("goes on with a new token when this one is turned down partway", async () => {
    const t = setup();
    const asked = startWorld(calculates, badToken, said);
    const reply = await ask(t);

    expect(reply).toMatchObject({ status: "complete", content: "Check the fan." });
    expect(reply?.phases).toHaveLength(1);
    expect(asked.map(({ token }) => token)).toEqual(["secret-access-0", "secret-access-0", "secret-access-1"]);
  });
});

describe("a Grok reply that can't finish says why, and nothing else answers", () => {
  const limit = planSentinel("grok", "limit_reached");

  test("the limit is reached, with when it ends kept for Settings", async () => {
    const t = setup();
    const asked = startWorld(() =>
      apiError(429, "subscription:free-usage-exhausted", "All used.", { "Retry-After": "3600" }),
    );
    expect(await ask(t)).toMatchObject(failed(limit));
    expect(await as(t).query(api.aiPlans.connections.list)).toMatchObject([{ limitedUntil: expect.any(Number) }]);
    expect(asked.map(({ address }) => address)).toEqual([ADDRESS.responses]);
  });

  test.each<[string, () => Response]>([
    ["the answer fails", () => gaveUp("subscription:free-usage-exhausted")],
    ["an error arrives", () => brokeOff("personal-team-blocked:spending-limit")],
  ])("the limit comes up partway: %s", async (_, answer) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = setup();
    startWorld(answer);
    expect(await ask(t)).toMatchObject(failed(limit));
  });

  test("the connection drops partway, and what was written is kept as stopped", async () => {
    const t = setup();
    startWorld(cutOff);
    expect(await ask(t)).toMatchObject({ status: "stopped", content: "Check the fan." });
  });

  test("the provider gives up partway, and half an answer isn't saved as a whole one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = setup();
    startWorld(() => gaveUp("server_error"));
    expect(await ask(t)).toMatchObject(failed("AI provider error: Grok couldn't answer this request."));
  });
});
