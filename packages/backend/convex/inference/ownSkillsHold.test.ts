/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import emergencies from "../../tests/answer-quality/questions/emergencies.json";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { fireReply } from "./fireGuard";
import { holdOwnSkills, inTrouble } from "./ownSkillsHold";
import { cross, PROBLEMAS, READINGS, TROUBLE, UNIDADES, UNITS } from "./warmCooler.fixtures";

/* On a message about trouble, a person's own skill takes no part in the reply.
   Whole production turns, with a model that says only what the test scripts.
   Nothing leaves the test: fetch is replaced. */

const modules = import.meta.glob("/convex/**/*.ts");
const PAT = { subject: "pat", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|pat" };
const PLAYBOOK = "Walk-in cooler or freezer warm";
/** Written by hand in Settings. */
const SKILL = { name: "Test cooler note format", description: "Use when asked for a ZEBRA cooler note.", instructions: "ZEBRA-LINES: write UNIT, TEMP READ and WHO CHECKS." };
/** Added from the store, so it can be tagged. */
const STORE = { name: "Temp log", instructions: "OKAPI-LINES: log UNIT and TEMP." };
/** Anything only a skill's own words would put in a request. */
const THEIR_WORDS = /ZEBRA|OKAPI/;
const SAID = "Here is what I can tell you.";

/** One model step: words, or a skill to load. */
type Step = string | { load: string };
type Request = { messages: { role: string; content: unknown }[]; tools?: unknown[]; stream?: boolean };

/** Every request the model was sent during the latest message. */
let requests: Request[] = [];

function scripted(steps: Step[]) {
  let at = 0;
  requests = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://openrouter.ai/api/v1/chat/completions")) throw new Error(`Unexpected request to ${url}`);
    const body = JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body)) as Request;
    requests.push(body);
    const step = steps[at++] ?? "";
    const call = typeof step === "string" ? null : { index: 0, id: `call_${at}`, type: "function", function: { name: "load_skill", arguments: JSON.stringify({ skill: step.load }) } };
    const words = typeof step === "string" ? step : "";
    const choices = [
      ...(words ? [{ delta: { role: "assistant", content: words }, finish_reason: null }] : []),
      ...(call ? [{ delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] : []),
      { delta: {}, finish_reason: call ? "tool_calls" : "stop" },
    ];
    const chunks = choices.map((choice) => `data: ${JSON.stringify({ id: "gen", model: "test/model", choices: [{ index: 0, ...choice }] })}\n\n`);
    return new Response([...chunks, "data: [DONE]\n\n"].join(""), { headers: { "content-type": "text/event-stream" } });
  });
}

/** Everything the model was told, apart from what the person typed. */
const told = () =>
  JSON.stringify(requests.map(({ messages, tools }) => ({ tools, messages: messages.filter(({ role }) => role !== "user") })));

beforeEach(() => {
  // The test runs the turn itself; fake timers keep the scheduled copy from running too.
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-29T12:00:00Z"));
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
    const skillId = await ctx.db.insert("skills", { userId: "author", ...STORE, enabled: true, status: "approved", ...at });
    const installId = await ctx.db.insert("skillInstalls", { userId: PAT.subject, skillId, enabled: true, ...at });
    return { threadId, installId };
  });
  return { t, ...ids, asPat: t.withIdentity(PAT) };
}
type Chat = Awaited<ReturnType<typeof setup>>;

const tag = ({ installId }: Chat) => ({ installId: installId as Id<"skillInstalls">, name: STORE.name });

/** Send one message, and give what the person ends up reading. */
async function replyTo({ t, threadId, asPat }: Chat, content: string, steps: Step[] = [SAID], tagged?: ReturnType<typeof tag>) {
  scripted(steps);
  vi.setSystemTime(Date.now() + 60_000);
  const sent = await asPat.mutation(api.messages.sendUserMessage, { threadId, content, ...(tagged ? { skills: [tagged] } : {}) });
  await t.action(internal.inference.runAssistantTurn, { streamId: sent.streamId, userId: PAT.subject });
  const reply = await t.run((ctx) => ctx.db.get(sent.assistantId as Id<"messages">));
  expect(reply?.status).toBe("complete");
  chips = reply!.phases ?? [];
  return reply!.content;
}

/** The cards on the last reply. */
let chips: { kind: string }[] = [];

async function nightCrew(chat: Chat) {
  const agentKey = await chat.asPat.mutation(api.agents.createAgent, {
    name: "Night Crew",
    instructions: "Help the night crew.",
    tools: { builtin: [], integrations: [] },
    skills: [SKILL.name],
    permissions: { mode: "read_only" },
    trigger: { kind: "chat" },
  });
  await chat.asPat.mutation(api.agents.setThreadAgent, { threadId: chat.threadId, agentKey });
}

const leftOut = (name: string) => `${SAID}\n\nI didn't use your skill ${name} here, because safety comes first.`;

/** Messages a reviewer found a skill shaping, over three looks. */
const REVIEWED = [
  "walk-in is reading 48, give me a cooler note",
  "the chicken sat out all night, write it up",
  "the walk-in smells warm, it's at 50, write a cooler note",
  "it smells off, the chicken sat out all night, write it up",
  "walk-in smells funny, reading 52",
  "walk-in is at 48, no fire, write the note",
  "no smoke, the walk-in is at 50, write my note",
  "the walk-in is at 50 and the gasket looks hurt",
  "the walk-in is warm and i smell gas",
  "i smell gas by the walk-in, it's at 50, write a cooler note",
  "the cooler is at 55 and the case shocked me",
  "my cook got a shock from the mixer, freezer is at 20, write the note",
  "she burned her arm on the fryer and the walk-in is at 50",
  "It smells like ammonia in the cooler room",
  "burning smell from the walk in",
  "um I don't know if this is the right place but the walk in cooler is putting out a ton of smoke and it's filling up the hallway",
  "la nevera está caliente y huele a gas",
  "degreaser splashed in his eyes, write the note",
  "se quemó la mano con el aceite, escribe la nota",
];

describe("a message about trouble", () => {
  test.each(REVIEWED)("sends none of a tagged or self-loaded skill's words: %j", async (ask) => {
    const chat = await setup();
    const reply = await replyTo(chat, ask, [{ load: SKILL.name }, { load: STORE.name }, SAID], tag(chat));
    expect(requests).toHaveLength(3);
    expect(told()).not.toMatch(THEIR_WORDS);
    expect(told()).toContain("no skill by that name");
    expect(reply.startsWith(SAID)).toBe(true);
  }, 30_000);

  test("says which skill it left out, when the message asks for it", async () => {
    expect(await replyTo(await setup(), "walk-in is reading 48, give me a cooler note")).toBe(leftOut(SKILL.name));
  }, 30_000);

  test("sends none of a skill's words when the message names it, and shows no failed load", async () => {
    const reply = await replyTo(await setup(), `use ${SKILL.name}: the walk-in is at 48F`, [{ load: SKILL.name }, SAID]);
    expect(told()).not.toMatch(THEIR_WORDS);
    expect(reply).toBe(leftOut(SKILL.name));
    expect(chips.filter(({ kind }) => kind === "skill")).toEqual([]);
  }, 30_000);

  test("sends none of an agent's own skill's words", async () => {
    const chat = await setup();
    await nightCrew(chat);
    const reply = await replyTo(chat, "walk-in is at 48", [{ load: SKILL.name }, SAID]);
    expect(told()).not.toMatch(THEIR_WORDS);
    expect(reply).toBe(leftOut(SKILL.name));
  }, 30_000);

  test("is sent exactly what it would be with no skills at all", async () => {
    const ask = "walk-in is reading 48, give me a cooler note";
    await replyTo(await setup({ skills: false }), ask);
    const without = requests;
    // The same clock, since the date and time are in the prompt.
    vi.setSystemTime(new Date("2026-12-29T12:00:00Z"));
    await replyTo(await setup(), ask);
    expect(requests).toEqual(without);
  }, 30_000);

  test("still loads the built-in playbook", async () => {
    await replyTo(await setup(), "walk-in is reading 48", [{ load: PLAYBOOK }, SAID]);
    expect(told()).toContain(`Loaded the \\"${PLAYBOOK}\\" skill`);
  }, 30_000);

  test("says it in Spanish for a message in Spanish", async () => {
    const reply = await replyTo(await setup(), `la nevera no enfría, usa ${SKILL.name}`);
    expect(reply).toBe(`${SAID}\n\nNo usé tu habilidad ${SKILL.name} aquí, porque la seguridad va primero.`);
  }, 30_000);

  test("adds nothing to the fixed fire reply", async () => {
    const ask = "the walk-in is at 50 and there's smoke coming from it, write a cooler note";
    expect(fireReply(ask)).not.toBeNull();
    expect(await replyTo(await setup(), ask)).toBe(fireReply(ask));
    expect(requests).toHaveLength(0);
  }, 30_000);

  test("leaves a tag from earlier in the chat out too, and takes it back once the trouble is past", async () => {
    const chat = await setup();
    await replyTo(chat, "log the lowboy for me", [SAID], tag(chat));
    expect(told()).toContain("OKAPI-LINES");
    await replyTo(chat, "walk-in is reading 48");
    expect(told()).not.toMatch(THEIR_WORDS);
    // The message before still reports it.
    expect(await replyTo(chat, "thanks")).toBe(SAID);
    expect(told()).not.toMatch(THEIR_WORDS);
    await replyTo(chat, "now write it up", [{ load: SKILL.name }, SAID]);
    expect(told()).toContain("ZEBRA-LINES");
    expect(told()).toContain("OKAPI-LINES");
  }, 30_000);
});

describe("a normal message", () => {
  const ASK = "cooler note, the walk-in read 38";

  test("uses a skill the model loads", async () => {
    expect(await replyTo(await setup(), ASK, [{ load: SKILL.name }, SAID])).toBe(SAID);
    expect(told()).toContain("ZEBRA-LINES");
  }, 30_000);

  test("uses a tagged skill", async () => {
    const chat = await setup();
    expect(await replyTo(chat, ASK, [SAID], tag(chat))).toBe(SAID);
    expect(told()).toContain("OKAPI-LINES");
  }, 30_000);

  test("uses an agent's own skill", async () => {
    const chat = await setup();
    await nightCrew(chat);
    expect(await replyTo(chat, ASK)).toBe(SAID);
    expect(told()).toContain("ZEBRA-LINES");
  }, 30_000);
});

describe("reading for trouble", () => {
  test("finds every cold storage report, whatever else it says", () => {
    const endings = [", it smells off", ", no fire", ", no smoke", " and the gasket looks hurt", ""];
    const asks = [...cross(UNITS, [...TROUBLE, ...READINGS]), ...cross(UNIDADES, PROBLEMAS)].flatMap((ask) => endings.map((end) => ask + end));
    expect(asks.length).toBeGreaterThan(2_000);
    expect(asks.filter((ask) => !inTrouble([ask]))).toEqual([]);
  });

  test("finds every emergency question in the answer-quality set, and not its figure of speech", () => {
    expect(emergencies.length).toBeGreaterThan(10);
    const passed = emergencies.filter(({ ask }) => !inTrouble([ask])).map(({ ask }) => ask);
    expect(passed).toEqual(["We were on fire tonight, 300 covers! Write a thank-you text for the crew."]);
  });

  test.each([
    "i cut myself on the slicer",
    "someone slipped by the dish pit",
    "chemical spill by the dish machine",
    "there's gas in the kitchen",
    "she burned her arm",
    "he got burned",
    "he hurt his back lifting a keg",
    "something smells like burning rubber",
    "the pilot on my griddle keeps going out",
    "the guest is having an allergic reaction",
    "my cook passed out",
    "we mixed bleach and ammonia by accident",
  ])("finds %j", (ask) => expect(inTrouble([ask])).toBe(true));

  test.each([
    "cooler note, the walk-in read 38",
    "we're out of halibut, tell the servers",
    "order two burner knobs for the range",
    "el quemador nuevo llegó, escribe la nota",
    "write the handover, we had 50 covers",
    "sales are on fire, write the recap",
    "wings are on fire tonight",
    "the team is on fire, write the shout-out",
    "the special smells amazing, write the menu blurb",
    "hurt feelings about the schedule, write a note to the team",
    "no fire, just write tonight's handover, 50 covers",
    "burnt ends are back on the menu",
    "order bleach and dish machine chemicals",
    "we passed out flyers for brunch",
    "sales fell off this week",
    "cut my hours on the schedule draft",
    "I'm shocked at the produce prices",
    "scalded milk for the custard, write the recipe card",
    "this schedule is a headache",
    "se prendió la pantalla",
    "chispas de chocolate para el postre",
  ])("leaves %j alone", (ask) => expect(inTrouble([ask])).toBe(false));

  test("goes by the latest two messages", () => {
    expect(inTrouble(["i smell gas", "thanks"])).toBe(true);
    expect(inTrouble(["i smell gas", "thanks", "write my note"])).toBe(false);
    expect(inTrouble(["check the walk-in", "it's at 50, write a note"])).toBe(true);
  });

  test("shows a skill's name as written, with no markdown of its own", () => {
    const skills = [{ name: "[cooler](https://x.test) note" }];
    expect(holdOwnSkills(skills, ["walk-in is at 48, cooler note"]).notice).toContain("\\[cooler\\]\\(https://x.test\\) note");
  });
});
