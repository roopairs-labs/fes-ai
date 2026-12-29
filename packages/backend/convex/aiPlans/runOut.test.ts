/// <reference types="vite/client" />
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { as, KEYS } from "../modelKeys/ownKeys.fixtures";
import { planSentinel } from "./problems";
import {
  ANN, ANSWERS, ask, CHATGPT, choose, connect, GROK, inOrder, listModel, replies, said, saveKey, send, settle,
  setup, SHARED_KEY, SLUG, startProviders, stubRunOutEnv, type T, type Who,
} from "./runOut.fixtures";

/* What happens to a reply when the plan or key it runs on has nothing left:
   which choice sends it where, and what never moves it. */

const LIMITED = { status: "error", content: planSentinel("chatgpt", "limit_reached") };

beforeAll(async () => {
  const modules = import.meta.glob("/convex/**/*.ts");
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  stubRunOutEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** ChatGPT and Grok connected, ChatGPT out, and an OpenRouter key on FES AI. */
async function chatgptOut(choice: "ask" | "next" | "credits" = "next") {
  const t = await setup();
  const world = startProviders();
  world.answers.chatgpt = ANSWERS.limit;
  await connect(t, "chatgpt");
  await connect(t, "grok");
  await choose(t, choice);
  return { t, ...world };
}

describe("Ask me", () => {
  test("is what happens until someone says otherwise, and nothing else is asked", async () => {
    const t = await setup();
    const { answers, who } = startProviders();
    answers.chatgpt = ANSWERS.limit;
    await connect(t, "chatgpt");
    await connect(t, "grok");
    await saveKey(t, "openai");
    await saveKey(t, "openrouter");
    await listModel(t);
    const reply = await ask(t);

    expect(reply).toMatchObject(LIMITED);
    expect(reply).not.toHaveProperty("switched");
    expect(who()).toEqual(["chatgpt"]);
  });

  test("can be chosen again", async () => {
    const { t, who } = await chatgptOut("next");
    await choose(t, "ask");
    expect(await ask(t)).toMatchObject(LIMITED);
    expect(who()).toEqual(["chatgpt"]);
  });
});

describe("Use my next plan or key", () => {
  test("answers on the next one, says what ran out, and leaves the chat's pick alone", async () => {
    const { t, who } = await chatgptOut();
    const reply = await ask(t);

    expect(who()).toEqual(["chatgpt", "grok"]);
    expect(reply).toMatchObject({
      status: "complete",
      content: said("grok"),
      model: GROK,
      switched: { ranOut: [{ kind: "plan", provider: "chatgpt" }], to: { kind: "plan", provider: "grok" } },
    });
    expect((await t.run((ctx) => ctx.db.get(reply.threadId)))?.model).toBe(CHATGPT);
    const listed = await as(t, ANN).query(api.messages.listForThread, { threadId: reply.threadId });
    expect(listed[1]).toMatchObject({
      role: "assistant",
      switched: {
        ranOut: [{ kind: "plan", provider: "chatgpt" }],
        to: { kind: "plan", provider: "grok" },
        picked: CHATGPT,
      },
    });
    expect(listed[1]).not.toHaveProperty("switched.replaced");
    expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);
  });

  test("uses the same model where the next one has it, else its first", async () => {
    const t = await setup();
    const { answers, asked } = startProviders();
    answers.chatgpt = ANSWERS.limit;
    await connect(t, "chatgpt");
    await saveKey(t, "openai");
    /* The menu lists the newer one first. */
    await listModel(t, "openai/gpt-5.5", 1);
    await listModel(t, SLUG, 2);
    await choose(t, "next");

    expect(await ask(t)).toMatchObject({ model: "openai/gpt-5.5", ownKey: "openai" });
    expect(asked.at(-1)).toMatchObject({ who: "openai", model: "gpt-5.5", key: KEYS.openai });

    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("models").collect()) {
        if (row.slug === "openai/gpt-5.5") await ctx.db.delete(row._id);
      }
    });
    expect(await ask(t)).toMatchObject({ model: SLUG, content: said("openai") });
  });

  test("moves off a key whose account is out of money", async () => {
    const t = await setup();
    const { answers, who } = startProviders();
    answers.openai = ANSWERS.unpaid;
    await listModel(t);
    await saveKey(t, "openai");
    await connect(t, "chatgpt");
    await inOrder(t, "openai", "chatgpt");
    await choose(t, "next");
    const reply = await ask(t, SLUG);

    expect(who().at(-1)).toBe("chatgpt");
    expect(reply).toMatchObject({
      status: "complete",
      content: said("chatgpt"),
      model: CHATGPT,
      switched: { ranOut: [{ kind: "key", provider: "openai" }], to: { kind: "plan", provider: "chatgpt" } },
    });
    expect(reply).not.toHaveProperty("ownKey");
  });

  test("runs on their own OpenRouter key when that is next, never on ours", async () => {
    const t = await setup();
    const { answers, asked } = startProviders();
    answers.openai = ANSWERS.unpaid;
    await listModel(t);
    await saveKey(t, "openai");
    await saveKey(t, "openrouter");
    await inOrder(t, "openai", "openrouter");
    await choose(t, "next");
    const reply = await ask(t, SLUG);

    expect(reply).toMatchObject({ status: "complete", model: SLUG, ownKey: "openrouter" });
    expect(asked.at(-1)).toMatchObject({ who: "openrouter", key: KEYS.openrouter });
    expect(asked.map(({ key }) => key)).not.toContain(SHARED_KEY);
  });

  test("passes over an OpenRouter key that isn't known to work", async () => {
    const t = await setup();
    const { who } = startProviders();
    await listModel(t);
    await saveKey(t, "openai");
    await saveKey(t, "openrouter");
    await t.run(async (ctx) => {
      const keys = await ctx.db.query("userModelKeys").collect();
      await ctx.db.patch(keys.find((key) => key.provider === "openrouter")!._id, { status: "unverified" });
    });
    await connect(t, "chatgpt");
    await inOrder(t, "openai", "openrouter", "chatgpt");
    await choose(t, "next");
    const { assistantId, streamId } = await send(t, SLUG);
    const move = { assistantId, streamId: streamId!, ranOut: { kind: "key" as const, provider: "openai" as const } };
    await t.mutation(internal.aiPlans.runOut.move, move);

    expect((await replies(t))[0]!.switched?.to).toEqual({ kind: "plan", provider: "chatgpt" });
    expect(who()).toEqual([]);
  });

  test("goes on past a second one that's out, and says both", async () => {
    const { t, answers, who } = await chatgptOut();
    answers.grok = ANSWERS.limit;
    await listModel(t);
    await saveKey(t, "openai");
    const reply = await ask(t);

    expect(who()).toEqual(["chatgpt", "grok", "openai"]);
    expect(reply).toMatchObject({
      status: "complete",
      content: said("openai"),
      switched: {
        ranOut: [{ kind: "plan", provider: "chatgpt" }, { kind: "plan", provider: "grok" }],
        to: { kind: "key", provider: "openai" },
        sent: { model: CHATGPT },
      },
    });
  });

  test("shows the last problem when nothing is left, without asking any twice or using credits", async () => {
    const { t, answers, who } = await chatgptOut();
    answers.grok = ANSWERS.limit;
    const reply = await ask(t);

    expect(who()).toEqual(["chatgpt", "grok"]);
    expect(reply).toMatchObject({
      status: "error",
      content: planSentinel("grok", "limit_reached"),
      switched: { to: { kind: "plan", provider: "grok" } },
    });
  });

  test("shows the problem as ever with nothing to move to", async () => {
    const t = await setup();
    const { answers, who } = startProviders();
    answers.chatgpt = ANSWERS.limit;
    await connect(t, "chatgpt");
    await choose(t, "next");
    const reply = await ask(t);

    expect(reply).toMatchObject(LIMITED);
    expect(reply).not.toHaveProperty("switched");
    expect(who()).toEqual(["chatgpt"]);
  });

  test("starts after the one that ran out and comes round to the rest", async () => {
    const t = await setup();
    const { answers, who } = startProviders();
    answers.grok = ANSWERS.limit;
    await connect(t, "chatgpt");
    await connect(t, "grok");
    await listModel(t);
    await saveKey(t, "openai");
    await inOrder(t, "chatgpt", "grok", "openai");
    await choose(t, "next");
    await ask(t, GROK);
    expect(who()).toEqual(["grok", "openai"]);

    await inOrder(t, "chatgpt", "openai", "grok");
    await ask(t, GROK);
    expect(who().slice(2)).toEqual(["grok", "chatgpt"]);
  });

  test.each<[string, (t: T) => Promise<unknown>]>([
    ["paused", (t) => as(t, ANN).mutation(api.aiPlans.connections.setPaused, { provider: "grok", paused: true })],
    [
      "signed out",
      (t) => t.run(async (ctx) => {
        const rows = await ctx.db.query("aiPlanConnections").collect();
        await ctx.db.patch(rows.find((row) => row.provider === "grok")!._id, { state: { kind: "needs_reconnect" } });
      }),
    ],
    [
      "at its limit",
      (t) => t.run(async (ctx) => {
        const rows = await ctx.db.query("aiPlanConnections").collect();
        await ctx.db.patch(rows.find((row) => row.provider === "grok")!._id, { limitedUntil: Date.now() + 60_000 });
      }),
    ],
    ["without a model", (t) => t.run(async (ctx) => {
      const rows = await ctx.db.query("aiPlanConnections").collect();
      await ctx.db.patch(rows.find((row) => row.provider === "grok")!._id, { models: undefined });
    })],
  ])("passes over a plan that's %s", async (_, spoil) => {
    const { t, who } = await chatgptOut();
    await listModel(t);
    await saveKey(t, "openai");
    await spoil(t);
    await ask(t);
    expect(who()).toEqual(["chatgpt", "openai"]);
  });

  test.each<[string, (t: T) => Promise<unknown>]>([
    ["paused", (t) => as(t, ANN).mutation(api.modelKeys.manage.setPaused, { provider: "openai", paused: true })],
    [
      "turned down",
      (t) => t.run(async (ctx) => {
        const key = (await ctx.db.query("userModelKeys").collect())[0]!;
        await ctx.db.patch(key._id, { status: "invalid" });
      }),
    ],
    ["switched off here", async () => vi.stubEnv("FES_OWN_KEYS", "anthropic")],
  ])("passes over a key that's %s", async (_, spoil) => {
    const t = await setup();
    const { answers, who } = startProviders();
    answers.chatgpt = ANSWERS.limit;
    await connect(t, "chatgpt");
    await connect(t, "grok");
    await listModel(t);
    await saveKey(t, "openai");
    await inOrder(t, "chatgpt", "openai", "grok");
    await choose(t, "next");
    await spoil(t);
    await ask(t);
    expect(who()).toEqual(["chatgpt", "grok"]);
  });
});

describe("what never moves a reply", () => {
  test.each<[string, () => Response | Promise<Response>]>([
    ["a plan that doesn't include it", () => Response.json({ error: { type: "usage_not_included" } }, { status: 429 })],
    ["being busy", ANSWERS.refused(429, "rate_limit_exceeded")],
    ["a failure nobody knows", ANSWERS.refused(500, "server_error")],
    ["a network failure", () => Promise.reject(new TypeError("network down"))],
  ])("on a plan: %s", async (_, answer) => {
    const { t, answers, who } = await chatgptOut();
    answers.chatgpt = answer;
    const reply = await ask(t);

    expect(reply.status).toBe("error");
    expect(reply).not.toHaveProperty("switched");
    expect(new Set(who())).toEqual(new Set<Who>(["chatgpt"]));
  });

  test.each<[string, () => Response | Promise<Response>]>([
    ["a key that's turned down", ANSWERS.refused(401, "invalid_api_key")],
    ["a key that isn't allowed", ANSWERS.refused(403, "permission_error")],
    ["being busy", ANSWERS.refused(429, "rate_limit_exceeded")],
    ["a failure nobody knows", ANSWERS.refused(500, "server_error")],
    ["a network failure", () => Promise.reject(new TypeError("network down"))],
  ])("on a key: %s", async (_, answer) => {
    const t = await setup();
    const { answers, who } = startProviders();
    answers.openai = answer;
    await listModel(t);
    await saveKey(t, "openai");
    await connect(t, "chatgpt");
    await choose(t, "next");
    const reply = await ask(t, SLUG);

    expect(reply.status).toBe("error");
    expect(reply).not.toHaveProperty("switched");
    expect(new Set(who())).toEqual(new Set<Who>(["openai"]));
  });

  test("a plan paused while it was being asked", async () => {
    const { t, answers, who } = await chatgptOut();
    answers.chatgpt = async () => {
      await as(t, ANN).mutation(api.aiPlans.connections.setPaused, { provider: "chatgpt", paused: true });
      return ANSWERS.tool();
    };
    const reply = await ask(t);

    expect(reply).toMatchObject({ status: "error", content: planSentinel("chatgpt", "paused") });
    expect(who()).toEqual(["chatgpt"]);
  });

  test("a sign-in that has ended", async () => {
    const { t, who } = await chatgptOut();
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("aiPlanConnections").collect();
      await ctx.db.patch(rows.find((row) => row.provider === "chatgpt")!._id, { state: { kind: "needs_reconnect" } });
    });
    expect(await ask(t)).toMatchObject({ content: planSentinel("chatgpt", "needs_reconnect") });
    expect(who()).toEqual([]);
  });

  test("a limit reached once the answer has started", async () => {
    const { t, answers, who } = await chatgptOut();
    answers.chatgpt = ANSWERS.afterText;
    const reply = await ask(t);

    expect(reply).toMatchObject(LIMITED);
    expect(who()).toEqual(["chatgpt"]);
  });

  test("a limit reached once it has shown some thinking", async () => {
    const { t, answers, who } = await chatgptOut();
    answers.chatgpt = ANSWERS.afterThinking;
    const reply = await ask(t, CHATGPT, { thinking: true });

    expect(reply).toMatchObject(LIMITED);
    expect(who()).toEqual(["chatgpt"]);
  });

  test("a limit reached after a tool has started", async () => {
    const { t, answers, who } = await chatgptOut();
    answers.chatgpt = (nth) => (nth === 1 ? ANSWERS.tool() : ANSWERS.limit());
    const reply = await ask(t);

    expect(reply).toMatchObject(LIMITED);
    expect(reply.phases).toEqual([expect.objectContaining({ kind: "calc" })]);
    expect(who()).toEqual(["chatgpt", "chatgpt"]);
  });
});

test("with plans and own keys switched off, there is nothing to choose and nothing moves", async () => {
  const t = await setup();
  const { who } = startProviders();
  await connect(t, "chatgpt");
  await connect(t, "grok");
  await choose(t, "next");
  vi.stubEnv("FES_AI_PLANS", "");
  vi.stubEnv("FES_OWN_KEYS", "");

  expect(await as(t, ANN).query(api.aiPlans.runOut.setting, {})).toBeNull();
  const reply = await ask(t);
  expect(reply).toMatchObject({ status: "error", content: planSentinel("chatgpt", "off") });
  expect(who()).toEqual([]);
  await choose(t, "credits");
  expect((await t.run((ctx) => ctx.db.query("aiPlanOrders").unique()))?.whenRunOut).toBe("next");
});

describe("what the setting offers", () => {
  const offers = (t: T) => as(t, ANN).query(api.aiPlans.runOut.setting, {});

  test("nothing without a plan or key, and nothing to choose between with one", async () => {
    const t = await setup();
    startProviders();
    expect(await offers(t)).toBeNull();
    await connect(t, "chatgpt");
    expect(await offers(t)).toBeNull();
  });

  test("the next one with two, and credits only where billing is on", async () => {
    const t = await setup();
    startProviders();
    await connect(t, "chatgpt");
    await connect(t, "grok");
    expect(await offers(t)).toEqual({ choice: "ask", offers: ["ask", "next"] });
    vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
    await choose(t, "credits");
    expect(await offers(t)).toEqual({ choice: "credits", offers: ["ask", "next", "credits"] });
    vi.stubEnv("AUTUMN_SECRET_KEY", "");
    expect(await offers(t)).toEqual({ choice: "ask", offers: ["ask", "next"] });
  });

  test("survives the order being saved, and the other way round", async () => {
    const t = await setup();
    startProviders();
    await choose(t, "next");
    await connect(t, "chatgpt");
    await connect(t, "grok");
    await inOrder(t, "grok", "chatgpt");
    expect(await offers(t)).toMatchObject({ choice: "next" });
    expect((await as(t, ANN).query(api.aiPlans.order.list, {})).map(({ provider }) => provider)).toEqual(["grok", "chatgpt"]);
  });
});
