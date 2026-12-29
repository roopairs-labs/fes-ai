import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { as, connectPlan, setOwnConnections, setup, workspace, type T } from "./controls.fixtures";
import { stubPlanEnv } from "./standIn.fixtures";

/* The order someone arranges their plans and keys in. */

const saveKey = (t: T, userId: string, provider: "openai" | "openrouter") =>
  t.run((ctx) =>
    ctx.db.insert("userModelKeys", { userId, provider, keyCipher: "x", last4: "0000", status: "valid", createdAt: 0 }),
  );
const list = async (t: T, who = "ann") =>
  (await as(t, who).query(api.aiPlans.order.list, {})).map(({ provider }) => provider);
const save = (t: T, order: ("chatgpt" | "grok" | "openai" | "openrouter")[], who = "ann") =>
  as(t, who).mutation(api.aiPlans.order.save, { order });
const menu = async (t: T) => (await as(t, "ann").query(api.aiPlans.menu.list, {})).map(({ provider }) => provider);

async function connected() {
  const t = setup();
  await connectPlan(t, "ann", "chatgpt");
  await connectPlan(t, "ann", "grok");
  await saveKey(t, "ann", "openai");
  return t;
}

beforeEach(() => {
  stubPlanEnv("chatgpt,grok");
  vi.stubEnv("FES_OWN_KEYS", "openai");
});
afterEach(() => vi.unstubAllEnvs());

describe("the order of plans and keys", () => {
  test("starts with plans, then keys, one entry for each provider", async () => {
    const t = await connected();
    expect(await list(t)).toEqual(["chatgpt", "grok", "openai"]);
  });

  test("is kept, and sets the order of plans in the model menu", async () => {
    const t = await connected();
    await save(t, ["openai", "grok", "chatgpt"]);
    expect(await list(t)).toEqual(["openai", "grok", "chatgpt"]);
    expect(await menu(t)).toEqual(["grok", "chatgpt"]);
  });

  test("remembers where something was after it's gone and back, and puts anything new last", async () => {
    const t = await connected();
    await save(t, ["grok", "openai", "chatgpt"]);
    await as(t, "ann").mutation(api.aiPlans.connections.disconnect, { provider: "grok" });
    await save(t, ["chatgpt", "openai"]);
    await connectPlan(t, "ann", "grok");
    await saveKey(t, "ann", "openrouter");
    expect(await list(t)).toEqual(["chatgpt", "openai", "grok", "openrouter"]);
  });

  test("two tabs leave one order with nothing twice", async () => {
    const t = await connected();
    await Promise.all([save(t, ["openai", "grok", "chatgpt"]), save(t, ["grok", "chatgpt", "openai"])]);
    expect([...(await list(t))].sort()).toEqual(["chatgpt", "grok", "openai"]);
    expect(await t.run((ctx) => ctx.db.query("aiPlanOrders").collect())).toHaveLength(1);
  });

  test("refuses a provider named twice", async () => {
    const t = await connected();
    await expect(save(t, ["grok", "grok"])).rejects.toThrow("once");
  });

  test("is each person's own", async () => {
    const t = await connected();
    await save(t, ["openai", "grok", "chatgpt"], "bob");
    expect(await list(t)).toEqual(["chatgpt", "grok", "openai"]);
    expect(await list(t, "bob")).toEqual([]);
  });

  test("marks what is paused, and is empty where the workspace turned it off", async () => {
    const t = await connected();
    await workspace(t, { olive: "owner", ann: "member" });
    await as(t, "ann").mutation(api.aiPlans.connections.setPaused, { provider: "grok", paused: true });
    expect(await as(t, "ann").query(api.aiPlans.order.list, {})).toContainEqual({
      provider: "grok",
      kind: "plan",
      paused: true,
    });
    await setOwnConnections(t, "olive", false);
    expect(await list(t)).toEqual([]);
  });

  test("is nothing while plans and own keys are switched off", async () => {
    const t = await connected();
    await saveKey(t, "ann", "openrouter");
    vi.stubEnv("FES_AI_PLANS", "");
    vi.stubEnv("FES_OWN_KEYS", "");
    expect(await list(t)).toEqual([]);
    await save(t, ["openrouter"]);
    expect(await t.run((ctx) => ctx.db.query("aiPlanOrders").collect())).toEqual([]);
  });
});
