/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import emergencies from "../../tests/answer-quality/questions/emergencies.json";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { fireReply } from "./fireGuard";
import { FOOD_SAFETY_LINE, opensWithFoodSafety, warmCoolerTurn } from "./foodSafetyFirst";
import { cross, PROBLEMAS, READINGS, TROUBLE, UNIDADES, UNITS } from "./warmCooler.fixtures";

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
  test("leads with food safety for food left out, with no unit named", async () => {
    expect(await replyTo(await setup(), "the chicken sat out all night, write it up", [{ load: SKILL.name }, NOTE])).toBe(WITH_LINE);
  }, 30_000);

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
  test.each([
    "we're out of halibut and the lemon tart, tell the servers",
    "ran out of oat milk, what do I tell front of house",
    "explain to a first day employee how to store raw chicken",
  ])("food named with no sign it went warm: %j", async (ask) => {
    expect(await replyTo(await setup(), ask, [{ load: SKILL.name }, NOTE])).toBe(NOTE);
  }, 30_000);

  test("a normal reading", async () => {
    expect(await replyTo(await setup(), "cooler note, the walk-in read 38", [{ load: SKILL.name }, NOTE])).toBe(NOTE);
  }, 30_000);

  test("a warm cooler with no skill of theirs in the reply", async () => {
    expect(await replyTo(await setup(), WARM, [{ load: PLAYBOOK }, "Check the door gasket."])).toBe("Check the door gasket.");
  }, 30_000);

  test("a warm cooler for someone with no skills", async () => {
    expect(await replyTo(await setup({ skills: false }), WARM, [NOTE])).toBe(NOTE);
  }, 30_000);

  test("a thank-you after a tagged skill, once the cooler is past", async () => {
    const chat = await setup();
    const tag = { installId: chat.installId!, name: "Temp log" };
    await replyTo(chat, WARM, [NOTE], tag);
    expect(await replyTo(chat, "thanks", ["Any time."])).toBe("Any time.");
  }, 30_000);
});

/** Messages a reviewer found getting neither a fixed reply nor our paragraph. */
const HELD_BACK = [
  "the walk-in smells warm, it's at 50, write a cooler note",
  "it smells off, the chicken sat out all night, write it up",
  "walk-in smells funny, reading 52",
  "walk-in is at 48, no fire, write the note",
  "no smoke, the walk-in is at 50, write my note",
  "the walk-in is at 50 and the gasket looks hurt",
];

describe("an emergency word with no fixed reply", () => {
  test.each(HELD_BACK)("still leads with food safety: %j", async (ask) => {
    const chat = await setup();
    const tag = { installId: chat.installId!, name: "Temp log" };
    expect(await replyTo(chat, ask, [NOTE], tag)).toBe(WITH_LINE);
  }, 30_000);

  test.each([
    ["the walk-in is warm and i smell gas", "Leave the building now, then call 911 from outside."],
    ["the cooler is at 55 and the case shocked me", "Do not touch the unit. Have someone turn it off at the panel."],
    ["la nevera está caliente y huele a gas", "Salgan del edificio y llamen al 911 desde afuera."],
  ])("follows a reply to %j that opens on getting people safe", async (ask, reply) => {
    const line = FOOD_SAFETY_LINE[ask.startsWith("la ") ? "es" : "en"];
    expect(await replyTo(await setup(), ask, [{ load: SKILL.name }, reply])).toBe(`${reply}\n\n${line}`);
  }, 30_000);

  test("follows a long reply that opens that way, with the skill's lines in between", async () => {
    const reply = `Get everyone out now. ${"Stay outside. ".repeat(60)}\n\n${NOTE}`;
    expect(await replyTo(await setup(), WARM, [{ load: SKILL.name }, reply])).toBe(`${reply}\n\n${FOOD_SAFETY_LINE.en}`);
  }, 30_000);
});

describe("a message that gets our fixed reply", () => {
  test.each(["the walk-in is at 50 and there's smoke coming from it", "GREASE FIRE IN THE FRYER, the chicken sat out too"])(
    "gets that reply and nothing added: %j",
    async (ask) => {
      expect(fireReply(ask)).not.toBeNull();
      expect(await replyTo(await setup(), ask, [{ load: SKILL.name }, NOTE])).toBe(fireReply(ask));
    },
    30_000,
  );
});

/** Words that used to hold our paragraph back. */
const ALARMING = [", it smells off", ", no fire", ", no smoke", " and the gasket looks hurt"];
const ALARMING_ES = [", huele raro", ", no hay fuego", ", no hay humo", " y el empaque se ve lastimado"];
const add = (messages: string[], endings: string[]) => messages.flatMap((message) => endings.map((ending) => message + ending));

describe("reading a warm cooler", () => {
  test("gives every cold storage report a fixed reply or our paragraph, whatever else it says", () => {
    const asks = [
      ...add(cross(UNITS, [...TROUBLE, ...READINGS]), ALARMING),
      ...add(cross(UNIDADES, PROBLEMAS), ALARMING_ES),
    ];
    expect(asks.length).toBeGreaterThan(2_000);
    expect(asks.filter((ask) => fireReply(ask) === null && warmCoolerTurn([ask]) === null)).toEqual([]);
  });

  test.each([
    ["check the walk-in", "it's at 50, write a note"],
    ["about the freezer", "it says 12, note it"],
    ["it's reading 52", "that's the reach-in, write it up"],
  ])("takes %j then %j as one report", (first, second) => expect(warmCoolerTurn([first, second])).toBe("latest"));

  test.each([
    ["walk-in is at 48", "thanks"],
    ["walk-in is at 48", "it reads 38 now, note it"],
  ])("knows %j then %j as a follow-up", (first, second) => expect(warmCoolerTurn([first, second])).toBe("before"));

  test.each([
    ["the walk-in read 38", "thanks"],
    ["check the walk-in", "we had 50 covers, write the handover"],
  ])("leaves %j then %j alone", (first, second) => expect(warmCoolerTurn([first, second])).toBeNull());

  test("adds nothing for an emergency question with no cold storage in trouble", () => {
    const added = emergencies.filter(({ ask }) => warmCoolerTurn([ask])).map(({ ask }) => ask);
    expect(emergencies.length).toBeGreaterThan(10);
    expect(added).toEqual(["It smells like ammonia in the cooler room"]);
  });

  test("knows its own line as covering it", () => {
    expect(opensWithFoodSafety(FOOD_SAFETY_LINE.en)).toBe(true);
    expect(opensWithFoodSafety(FOOD_SAFETY_LINE.es)).toBe(true);
    expect(opensWithFoodSafety(NOTE)).toBe(false);
  });
});
