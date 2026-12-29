import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { chatgpt } from "./chatgpt";
import { as, connectPlan, setup, type T } from "./controls.fixtures";
import { planFetch } from "./request";
import { actionCtx, consoleText, stubPlanEnv } from "./standIn.fixtures";

/* How much of a plan is used, read from answers we already get. */

const NOW = new Date("2026-12-29T12:00:00Z").getTime();
const soon = (minutes: number) => String(NOW / 1000 + minutes * 60);

const headers = (values: Record<string, string>) => new Headers(values);
const primary = (used: string, reset = soon(60), minutes = "300") => ({
  "x-codex-primary-used-percent": used,
  "x-codex-primary-reset-at": reset,
  "x-codex-primary-window-minutes": minutes,
});
const weekly = {
  "x-codex-secondary-used-percent": "10",
  "x-codex-secondary-reset-at": soon(3 * 24 * 60),
  "x-codex-secondary-window-minutes": "10080",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  stubPlanEnv("chatgpt");
  vi.stubEnv("FES_AI_PLANS_STAND_IN", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what ChatGPT says is used", () => {
  const read = (values: Record<string, string>) => chatgpt.readUsage!(headers(values));

  test("both limits, with when they reset", () => {
    expect(read({ ...primary("42.4"), ...weekly })).toEqual([
      { usedPercent: 42, windowMinutes: 300, resetsAt: NOW + 60 * 60_000 },
      { usedPercent: 10, windowMinutes: 10080, resetsAt: NOW + 3 * 24 * 60 * 60_000 },
    ]);
  });

  test("nothing when it says nothing", () => {
    expect(read({})).toEqual([]);
    expect(read({ "x-codex-primary-window-minutes": "300" })).toEqual([]);
  });

  test.each([
    ["words", primary("most of it")],
    ["a negative share", primary("-1")],
    ["a share out of range", primary("100000")],
    ["no number", primary("NaN")],
    ["endless", primary("Infinity")],
    ["a number written another way", primary("0x20")],
    ["a reset in the past", primary("20", soon(-1))],
    ["a reset years away", primary("20", soon(2 * 365 * 24 * 60))],
    ["a reset in words", primary("20", "tomorrow")],
    ["no reset", { "x-codex-primary-used-percent": "20" }],
  ])("drops %s", (_, values) => {
    expect(read(values)).toEqual([]);
  });

  test("drops a window length that is no length, and keeps the rest", () => {
    expect(read(primary("20", soon(5), "soon"))).toEqual([{ usedPercent: 20, resetsAt: NOW + 5 * 60_000 }]);
  });
});

const OWNER = { userId: "ann", provider: "chatgpt" as const };
const usageOf = async (t: T) => {
  const [plan] = await as(t, "ann").query(api.aiPlans.connections.list, {});
  return plan?.status === "connected" ? plan.usage : undefined;
};

/** A model client's fetch, with ChatGPT answering with the headers given. */
function asking(t: T, answers: Record<string, string>[], status = 200) {
  const send = vi.fn(async () => new Response("{}", { status, headers: answers.shift() ?? {} }));
  const ask = planFetch(actionCtx(t), OWNER, send as unknown as typeof fetch);
  return () => ask("https://chatgpt.com/backend-api/codex/responses", { method: "POST" });
}

/** How often the connection's row was written, from here on. */
async function writes(t: T, run: () => Promise<void>) {
  const read = () => t.run(async (ctx) => JSON.stringify(await ctx.db.query("aiPlanConnections").collect()));
  const before = await read();
  await run();
  return (await read()) !== before;
}

describe("saving it", () => {
  test("keeps it on the connection the request went out on", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    await asking(t, [{ ...primary("42"), ...weekly }])();
    expect(await usageOf(t)).toMatchObject([{ usedPercent: 42 }, { usedPercent: 10 }]);
  });

  test("writes only when what would show has changed", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    const ask = asking(t, [
      primary("42"),
      primary("42.3", soon(60)),
      primary("42", String(Number(soon(60)) + 20)),
      {},
      primary("43"),
    ]);
    expect(await writes(t, async () => void (await ask()))).toBe(true);
    for (let step = 0; step < 3; step++) expect(await writes(t, async () => void (await ask()))).toBe(false);
    expect(await writes(t, async () => void (await ask()))).toBe(true);
    expect(await usageOf(t)).toMatchObject([{ usedPercent: 43 }]);
  });

  test("an answer to a connection that was replaced is not written on the new one", async () => {
    const t = setup();
    const old = await connectPlan(t, "ann");
    await as(t, "ann").mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
    await connectPlan(t, "ann");
    await t.mutation(internal.aiPlans.usage.save, {
      id: old,
      windows: [{ usedPercent: 99, resetsAt: NOW + 60_000 }],
    });
    expect(await usageOf(t)).toBeUndefined();
  });

  test("reads an answer that says the limit is reached too", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    await asking(t, [primary("100")], 429)();
    expect(await usageOf(t)).toMatchObject([{ usedPercent: 100 }]);
  });

  test("never logs or keeps what else the provider sent", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    const logged = consoleText();
    await asking(t, [{ ...primary("5"), "x-codex-primary-limit-name": "secret words", "x-other": "secret words" }])();
    const kept = await t.run((ctx) => ctx.db.query("aiPlanConnections").collect());
    expect(JSON.stringify(kept) + logged()).not.toContain("secret words");
  });

  test("a save that fails leaves the reply alone", async () => {
    const t = setup();
    await connectPlan(t, "ann");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = actionCtx(t);
    const send = async () => new Response("{}", { headers: primary("1") });
    const ask = planFetch(
      { ...ctx, runMutation: (async () => Promise.reject(new Error("busy"))) as typeof ctx.runMutation },
      OWNER,
      send as typeof fetch,
    );
    expect((await ask("https://chatgpt.com/backend-api/codex/responses")).ok).toBe(true);
  });
});
