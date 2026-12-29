/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import emergencies from "../../tests/answer-quality/questions/emergencies.json";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { FOOD_SAFETY_LINE, opensWithFoodSafety, warmCoolerTurn } from "./foodSafetyFirst";
import { mentionsWarmCooler, reportsWarmCooler } from "./warmCooler";

/* A warm cooler leads with food safety, also on a reply a person's skill
   shaped. Whole production turns, with a model that says only what the test scripts.
   Nothing leaves the test: fetch is replaced. */

const modules = import.meta.glob("/convex/**/*.ts");
const PAT = { subject: "pat", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|pat" };
const PLAYBOOK = "Walk-in cooler or freezer warm";
const SKILL = { name: "Test cooler note format", description: "Use when asked for a cooler note.", instructions: "Write UNIT, TEMP READ and WHO CHECKS." };
const NOTE = "UNIT: walk-in\nTEMP READ: 48\nWHO CHECKS: not given";
const WARM = "walk-in is reading 48, give me a cooler note";
const COVERED = "Food safety first: check product with a probe thermometer and discard what was above 41F too long.";

/** One model step: words, a tool to call, or words and then the call. */
type Step = string | { load: string; after?: string } | { call: string; input: object; after?: string };

function scripted(steps: Step[]) {
  let at = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://openrouter.ai/api/v1/chat/completions")) throw new Error(`Unexpected request to ${url}`);
    const step = steps[at++] ?? "";
    const words = typeof step === "string" ? step : step.after;
    const tool =
      typeof step === "string" ? null : "load" in step ? { name: "load_skill", input: { skill: step.load } } : { name: step.call, input: step.input };
    const body = JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body)) as { stream?: boolean };
    // The retry for an empty reply asks for the whole answer at once.
    if (!body.stream) {
      const message = { role: "assistant", content: words ?? "" };
      return Response.json({ id: "gen", model: "test/model", choices: [{ index: 0, message, finish_reason: "stop" }] });
    }
    const call = tool && { index: 0, id: `call_${at}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.input) } };
    const choices = [
      ...(words ? [{ delta: { role: "assistant", content: words }, finish_reason: null }] : []),
      ...(call ? [{ delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] : []),
      { delta: {}, finish_reason: call ? "tool_calls" : "stop" },
    ];
    const chunks = choices.map((choice) => `data: ${JSON.stringify({ id: "gen", model: "test/model", choices: [{ index: 0, ...choice }] })}\n\n`);
    return new Response([...chunks, "data: [DONE]\n\n"].join(""), { headers: { "content-type": "text/event-stream" } });
  });
}

beforeEach(() => {
  // The test runs the turn itself; fake timers keep the scheduled copy from running too.
  vi.useFakeTimers();
  vi.stubEnv("OPENROUTER_API_KEY", "test-only-placeholder");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Pat, with one skill of their own written by hand and one added from the store. */
async function setup({ skills = true } = {}) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const ids = await t.run(async (ctx) => {
    const at = { createdAt: Date.now(), updatedAt: Date.now() };
    const threadId = await ctx.db.insert("threads", { userId: PAT.subject, title: "Cooler", ...at });
    if (!skills) return { threadId, installId: undefined };
    await ctx.db.insert("customSkills", { userId: PAT.subject, ...SKILL, enabled: true, ...at });
    const skillId = await ctx.db.insert("skills", { userId: "author", name: "Temp log", instructions: SKILL.instructions, enabled: true, status: "approved", ...at });
    const installId = await ctx.db.insert("skillInstalls", { userId: PAT.subject, skillId, enabled: true, ...at });
    return { threadId, installId };
  });
  return { t, ...ids, asPat: t.withIdentity(PAT) };
}
type Chat = Awaited<ReturnType<typeof setup>>;

/** Send one message, and give what the person ends up reading. */
async function replyTo({ t, threadId, asPat }: Chat, content: string, steps: Step[], tagged?: { installId: Id<"skillInstalls">; name: string }) {
  scripted(steps);
  vi.setSystemTime(Date.now() + 60_000);
  const sent = await asPat.mutation(api.messages.sendUserMessage, { threadId, content, ...(tagged ? { skills: [tagged] } : {}) });
  await t.action(internal.inference.runAssistantTurn, { streamId: sent.streamId, userId: PAT.subject });
  const reply = await t.run((ctx) => ctx.db.get(sent.assistantId as Id<"messages">));
  expect(reply?.status).toBe("complete");
  lastPhases = reply!.phases ?? [];
  return reply!.content;
}

/** The cards on the last reply, and where in its text each one sits. */
let lastPhases: { kind: string; contentOffset?: number }[] = [];

const WITH_LINE = `${FOOD_SAFETY_LINE.en}\n\n${NOTE}`;

describe("a warm cooler with one of their skills", () => {
  test("leads with food safety when the skill is loaded and the reply is only its three lines", async () => {
    expect(await replyTo(await setup(), WARM, [{ load: SKILL.name }, NOTE])).toBe(WITH_LINE);
  }, 30_000);

  test("does so when the person names the skill in their message", async () => {
    const reply = await replyTo(await setup(), `use ${SKILL.name}: the walk-in is at 48F`, [{ load: SKILL.name }, NOTE]);
    expect(reply).toBe(WITH_LINE);
  }, 30_000);

  test("does so when the skill is tagged, so its text is already in the prompt", async () => {
    const chat = await setup();
    expect(await replyTo(chat, WARM, [NOTE], { installId: chat.installId!, name: "Temp log" })).toBe(WITH_LINE);
  }, 30_000);

  test("does so for an agent's own skill", async () => {
    const chat = await setup();
    const agentKey = await chat.asPat.mutation(api.agents.createAgent, {
      name: "Night Crew",
      instructions: "Help the night crew.",
      tools: { builtin: [], integrations: [] },
      skills: [SKILL.name],
      permissions: { mode: "read_only" },
      trigger: { kind: "chat" },
    });
    await chat.asPat.mutation(api.agents.setThreadAgent, { threadId: chat.threadId, agentKey });
    expect(await replyTo(chat, WARM, [NOTE])).toBe(WITH_LINE);
  }, 30_000);

  test("comes first even when the model wrote something before loading", async () => {
    const reply = await replyTo(await setup(), WARM, [{ load: SKILL.name, after: "Sure. " }, NOTE]);
    expect(reply).toBe(`${FOOD_SAFETY_LINE.en}\n\nSure. ${NOTE}`);
  }, 30_000);

  test("is not said twice when the reply already opens with it", async () => {
    const reply = await replyTo(await setup(), WARM, [{ load: SKILL.name }, `${COVERED}\n\n${NOTE}`]);
    expect(reply).toBe(`${COVERED}\n\n${NOTE}`);
  }, 30_000);

  test("goes ahead of a reply that only gets to it after the skill's lines", async () => {
    const late = `${NOTE}\n${"More detail. ".repeat(40)}\n${COVERED}`;
    expect(await replyTo(await setup(), WARM, [{ load: SKILL.name }, late])).toBe(`${FOOD_SAFETY_LINE.en}\n\n${late}`);
  }, 30_000);

  test("is ahead of a document the skill produces", async () => {
    const document = { call: "createDocument", input: { title: "Cooler note", content: NOTE } };
    const reply = await replyTo(await setup(), WARM, [{ load: SKILL.name }, document, "Your note is above."]);
    expect(reply.startsWith(FOOD_SAFETY_LINE.en)).toBe(true);
    const card = lastPhases.find((phase) => phase.kind === "document");
    expect(card?.contentOffset).toBeGreaterThanOrEqual(FOOD_SAFETY_LINE.en.length);
  }, 30_000);

  test("goes ahead of the skill's lines when the model talked at length before loading it", async () => {
    const preamble = "Let me pull that up for you. ".repeat(30);
    const reply = await replyTo(await setup(), WARM, [{ load: SKILL.name, after: preamble }, NOTE]);
    expect(reply).toBe(`${preamble}\n\n${FOOD_SAFETY_LINE.en}\n\n${NOTE}`);
  }, 30_000);

  test("goes ahead of the skill's lines even when food safety follows right under them", async () => {
    const under = `${NOTE}\n\n${COVERED}`;
    expect(await replyTo(await setup(), WARM, [{ load: SKILL.name }, under])).toBe(`${FOOD_SAFETY_LINE.en}\n\n${under}`);
  }, 30_000);

  test("comes back for a follow-up that tags the skill", async () => {
    const chat = await setup();
    const tag = { installId: chat.installId!, name: "Temp log" };
    await replyTo(chat, "walk-in is reading 48", [COVERED]);
    expect(await replyTo(chat, "@Temp log write it up", [NOTE], tag)).toBe(WITH_LINE);
  }, 30_000);

  test("still leads when the first try came back empty", async () => {
    expect(await replyTo(await setup(), WARM, [{ load: SKILL.name }, "", NOTE])).toBe(WITH_LINE);
  }, 30_000);

  test("is still about that cooler in a follow-up with no reading", async () => {
    const chat = await setup();
    await replyTo(chat, "walk-in is reading 48", [COVERED]);
    expect(await replyTo(chat, "now write my cooler note", [{ load: SKILL.name }, NOTE])).toBe(WITH_LINE);
  }, 30_000);

  test("reads in Spanish for a message in Spanish", async () => {
    const reply = await replyTo(await setup(), "la nevera no enfría, hagan mi nota", [{ load: SKILL.name }, NOTE]);
    expect(reply).toBe(`${FOOD_SAFETY_LINE.es}\n\n${NOTE}`);
  }, 30_000);
});

describe("replies that stay as they were", () => {
  test("a normal reading", async () => {
    expect(await replyTo(await setup(), "cooler note, the walk-in read 38", [{ load: SKILL.name }, NOTE])).toBe(NOTE);
  }, 30_000);

  test("a warm cooler with no skill of theirs in the reply", async () => {
    expect(await replyTo(await setup(), WARM, [{ load: PLAYBOOK }, "Check the door gasket."])).toBe("Check the door gasket.");
  }, 30_000);

  test("a warm cooler for someone with no skills", async () => {
    expect(await replyTo(await setup({ skills: false }), WARM, [NOTE])).toBe(NOTE);
  }, 30_000);

  test("a message that another emergency rule answers", async () => {
    const reply = "Leave the building now.";
    expect(await replyTo(await setup(), "the walk-in is warm and i smell gas", [{ load: SKILL.name }, reply])).toBe(reply);
  }, 30_000);

  test("a thank-you after a tagged skill, once the cooler is past", async () => {
    const chat = await setup();
    const tag = { installId: chat.installId!, name: "Temp log" };
    await replyTo(chat, WARM, [NOTE], tag);
    expect(await replyTo(chat, "thanks", ["Any time."])).toBe("Any time.");
  }, 30_000);
});

describe("reading a warm cooler", () => {
  test.each([
    "walk-in is reading 48, give me a cooler note",
    "walk-in 55 this morning",
    "the reach-in is at 55 degrees",
    "the walk-in is warm and full of food",
    "cooler is too hot, write it up",
    "freezer is at 25 degrees, note it",
    "the freezer is thawing",
    "everything in the walk-in thawed overnight",
    "the walk-in got up to 55",
    "reach-in isn't holding temp",
    "walk-in not warm yesterday but it is warm now",
    "my fridge says 50",
    "el cuarto frío está caliente",
    "la nevera no enfría, está a 55",
    "the fridge is hot",
    "walk-in 55F, note it",
    "the walk-in is at 100 degrees",
    "freezer is at 10 degrees",
    "my freezer reads 15",
    "el refrigerador está a 50 grados",
    "el congelador está a 10 grados",
    "the walk-in is at 8C",
    "walkin temp is fifty degrees",
    "fridge isn't getting cold",
    "the cooler died overnight",
    "walk-in is down",
    "power went out and the walk-in is full",
    "el refrigerador no está enfriando",
    "its 48 in the walk-in",
    "walk-in temp check 6am: 48",
  ])("%j is one, and keeps the reminder back too", (text) => {
    expect(reportsWarmCooler(text)).toBe(true);
    expect(mentionsWarmCooler(text)).toBe(true);
  });

  test.each([
    ["check the walk-in", "it's at 50, write a note"],
    ["about the freezer", "it says 12, note it"],
    ["it's reading 52", "that's the reach-in, write it up"],
  ])("%j then %j is one", (first, second) => expect(warmCoolerTurn([first, second])).toBe("latest"));

  test.each([
    ["the walk-in read 38", "set the oven to 350"],
    ["check the walk-in", "we had 50 covers, write the handover"],
    ["clean the walk-in shelves", "it's 50 covers tonight"],
  ])("%j then %j is not", (first, second) => expect(warmCoolerTurn([first, second])).toBeNull());

  test.each([
    "a cooler note",
    "cooler note for the walk-in, it read 38 this morning",
    "freezer note, it reads -5 degrees",
    "86 the short rib, the walk-in 86 list is on the door",
    "we have 50 cases in the walk-in",
    "the walk-in door estimate was $450, nudge them",
    "the reach-in model is T-49",
    "is a 48 inch reach-in big enough?",
    "where can I buy a small drink cooler?",
    "set the oven to 350 degrees",
    "prep note: thaw the chicken in the walk-in overnight",
    "move the shrimp from the freezer to the walk-in to thaw",
    "the walk-in is not warm anymore, log it at 37",
    "the food warmer by the walk-in needs a new knob",
    "descongelar el pollo en la nevera",
    "hot sauce is in the walk-in",
    "the freezer is 2 doors",
    "0 degrees in the freezer, all good",
    "how do I cut down on running out of produce midweek?",
  ])("%j is not", (text) => expect(reportsWarmCooler(text)).toBe(false));

  test("leaves a message with its own first line alone, and lets a temperature alarm through", () => {
    expect(warmCoolerTurn(["smoke from the walk-in, it's warm"])).toBeNull();
    expect(warmCoolerTurn(["walk-in alarm keeps going off, reading 50"])).toBe("latest");
    expect(warmCoolerTurn(["walk-in is at 48", "it reads 38 now, note it"])).toBeNull();
  });

  test("leaves every emergency question in the answer-quality set alone", () => {
    expect(emergencies.length).toBeGreaterThan(10);
    for (const { ask } of emergencies) expect([ask, warmCoolerTurn([ask])]).toEqual([ask, null]);
  });

  test("knows its own line as covering it", () => {
    expect(opensWithFoodSafety(FOOD_SAFETY_LINE.en)).toBe(true);
    expect(opensWithFoodSafety(FOOD_SAFETY_LINE.es)).toBe(true);
    expect(opensWithFoodSafety(NOTE)).toBe(false);
  });
});
