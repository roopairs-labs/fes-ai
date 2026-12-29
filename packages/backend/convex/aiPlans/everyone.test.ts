/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { STAND_IN_URL, stubPlanEnv } from "./standIn.fixtures";

/* What features:get tells anyone, signed in or not, about AI plans and keys:
   which providers are on for everyone, and nothing else. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);

type Caller = Pick<ReturnType<typeof setup>, "query">;
const offered = async (t: Caller = setup()) => (await t.query(api.features.get, {})).aiPlans;

beforeEach(() => {
  stubPlanEnv();
  vi.stubEnv("FES_AI_PLANS_TESTERS", "");
});
afterEach(() => vi.unstubAllEnvs());

test.each([
  [undefined, ["openrouter"]],
  ["openai", ["openrouter", "openai"]],
  ["anthropic", ["openrouter", "anthropic"]],
  ["openai,anthropic", ["openrouter", "openai", "anthropic"]],
])("with FES_OWN_KEYS %j, anyone is told keys of %j can be saved", async (setting, expected) => {
  vi.stubEnv("FES_OWN_KEYS", setting);
  expect((await setup().query(api.features.get, {})).keyProviders).toEqual(expected);
});

describe("the plans anyone is told about", () => {
  test.each([undefined, "", " ", "gemini"])("none while FES_AI_PLANS is %j", async (setting) => {
    vi.stubEnv("FES_AI_PLANS", setting);
    expect(await offered()).toEqual([]);
  });

  test.each([
    ["chatgpt", ["chatgpt"]],
    ["grok", ["grok"]],
    ["claude", ["claude"]],
    ["grok, claude", ["grok", "claude"]],
    ["ChatGPT,claude", ["chatgpt", "claude"]],
    ["chatgpt,grok,claude", ["chatgpt", "grok", "claude"]],
  ])("with %j, only %j", async (setting, expected) => {
    vi.stubEnv("FES_AI_PLANS", setting);
    expect(await offered()).toEqual(expected);
  });

  test.each(["user_dana", " ", "user_dana,user_lee"])("none while the testers list is %j", async (testers) => {
    vi.stubEnv("FES_AI_PLANS", "chatgpt,grok,claude");
    vi.stubEnv("FES_AI_PLANS_TESTERS", testers);
    expect(await offered()).toEqual([]);
    const tester = setup().withIdentity({ subject: "user_dana" });
    expect(await offered(tester)).toEqual([]);
  });

  test("none when plans can't be stored here", async () => {
    vi.stubEnv("FES_AI_PLANS", "chatgpt");
    vi.stubEnv("AI_PLAN_ENCRYPTION_KEY", "");
    expect(await offered()).toEqual([]);
  });

  test("not a provider there is no way to reach yet", async () => {
    vi.stubEnv("FES_AI_PLANS", "chatgpt,grok,claude");
    vi.stubEnv("FES_AI_PLANS_STAND_IN", "");
    expect(await offered()).toEqual(["chatgpt", "grok"]);
  });

  test("someone with a plan gets the same answer as a visitor, with nothing about them in it", async () => {
    vi.stubEnv("FES_AI_PLANS", "chatgpt");
    vi.stubEnv("FES_AI_PLANS_STAND_IN", STAND_IN_URL);
    const t = setup();
    await t.run((ctx) =>
      ctx.db.insert("aiPlanConnections", {
        userId: "user_dana",
        provider: "chatgpt",
        label: "Plus",
        state: { kind: "needs_reconnect" },
        createdAt: 1,
      }),
    );

    const theirs = await t.withIdentity({ subject: "user_dana" }).query(api.features.get, {});
    expect(theirs).toEqual(await t.query(api.features.get, {}));
    expect(theirs.aiPlans).toEqual(["chatgpt"]);
    expect(JSON.stringify(theirs)).not.toMatch(/user_dana|Plus/);
  });
});
