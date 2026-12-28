import { expect, test } from "bun:test";
import { generateText, stepCountIs } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import { BUILTIN_SKILLS } from "../convex/builtinSkills";
import { createLoadSkillTool, LOAD_SKILL_NAME } from "../convex/inference/skills";

/* Through the AI SDK's own tool loop: a scripted model asks for a skill with
   something that isn't text, then with its name. */

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

type Skill = { name: string; description?: string };

async function loadSkills(...inputs: unknown[]) {
  return await loadFrom([{ name: "Finding parts" }], ...inputs);
}

async function loadFrom(skills: Skill[], ...inputs: unknown[]) {
  const saved: { name: string; ok: boolean }[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: [
      ...inputs.map((input, index) => ({
        content: [
          {
            type: "tool-call" as const,
            toolCallId: `call_${index}`,
            toolName: LOAD_SKILL_NAME,
            input: JSON.stringify(input),
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage,
        warnings: [],
      })),
      {
        content: [{ type: "text" as const, text: "Check the door gasket first." }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage,
        warnings: [],
      },
    ],
  });
  const { text } = await generateText({
    model,
    tools: {
      [LOAD_SKILL_NAME]: createLoadSkillTool({
        skills,
        fetchSkill: async (name) => ({ name, instructions: "Start with the model number." }),
        onLoaded: async ({ name, ok }) => {
          saved.push({ name, ok });
        },
      }),
    },
    stopWhen: stepCountIs(inputs.length + 1),
    prompt: "The walk-in is warm.",
  });
  /** What each call told the model, as its last step read it. */
  const told = model.doGenerateCalls
    .at(-1)!
    .prompt.flatMap((message) => (message.role === "tool" ? message.content.map((part) => JSON.stringify(part)) : []));
  return { told, saved, text };
}

test.each([
  ["a number", { skill: 7 }, "input.skill must be a string"],
  ["a list", { skill: ["Finding parts"] }, "input.skill must be a string"],
  ["an object", { skill: { name: "Finding parts" } }, "input.skill must be a string"],
  ["null", { skill: null }, "input.skill must be a string"],
  ["left out", {}, "input.skill must be a string"],
  ["sent on its own", "Finding parts", "input must be an object"],
])("a skill's name that is %s: the model hears what it must be, and the next try loads it", async (_what, input, heard) => {
  const { told, saved, text } = await loadSkills(input, { skill: "Finding parts" });
  expect(told[0]).toContain(heard);
  expect(told[1]).toContain("Start with the model number.");
  expect(saved).toEqual([{ name: "Finding parts", ok: true }]);
  expect(text).toBe("Check the door gasket first.");
});

test("a skill that isn't in the list is still refused, by name", async () => {
  const { told, saved } = await loadSkills({ skill: "Payroll Notes" });
  expect(told[0]).toContain("no skill by that name");
  expect(saved).toEqual([{ name: "Payroll Notes", ok: false }]);
});

/* The prompt lists a skill as "name: description", and a model can send all of
   that line, or the start of it, as the name. */

const WALK_IN = BUILTIN_SKILLS.find(({ name }) => name === "Walk-in cooler or freezer warm")!;
const LINE = `${WALK_IN.name}: ${WALK_IN.description}`;

test.each([
  ["the whole line", LINE],
  ["the start of it", `${WALK_IN.name}: Playbook for a walk-in cooler or`],
  ["the start of it and three dots", `${WALK_IN.name}: Playbook for a walk-in cooler or...`],
  ["the start of it and an ellipsis", `${WALK_IN.name}: Playbook for a walk-in cooler or…`],
  ["the name and its colon", `${WALK_IN.name}:`],
  ["the line in capitals, on two lines", LINE.toUpperCase().replace(": ", ":\n  ")],
])("a skill asked for by %s loads, under its own name", async (_what, skill) => {
  const { told, saved } = await loadFrom([...BUILTIN_SKILLS], { skill });
  expect(told[0]).toContain("Start with the model number.");
  expect(saved).toEqual([{ name: WALK_IN.name, ok: true }]);
});

test("asking by the line and then by the name loads it once", async () => {
  const { told } = await loadFrom([...BUILTIN_SKILLS], { skill: LINE }, { skill: WALK_IN.name });
  expect(told[1]).toContain("already loaded");
});

const CLOSE = [
  { name: "Cooler", description: "Warm boxes." },
  { name: "Cooler: walk-in", description: "Warm walk-ins." },
  { name: "Cooler or freezer", description: "Warm boxes of both kinds." },
];

test.each([
  ["Cooler", "Cooler"],
  ["Cooler: Warm boxes.", "Cooler"],
  ["Cooler: walk-in", "Cooler: walk-in"],
  ["Cooler: walk-in: Warm walk-ins.", "Cooler: walk-in"],
  ["Cooler or freezer: Warm boxes", "Cooler or freezer"],
])('with close names, "%s" loads "%s"', async (skill, name) => {
  expect((await loadFrom(CLOSE, { skill })).saved).toEqual([{ name, ok: true }]);
});

test.each([
  ["another description", CLOSE, "Cooler: Warm walk-ins."],
  ["words of its own after the name", CLOSE, "Cooler: the one for walk-ins"],
  ["no colon after the name", CLOSE, "Cooler Warm boxes."],
  ["part of a name", CLOSE, "Cooler or"],
  ["a description alone", CLOSE, "Warm boxes."],
  ["what two lines start with", CLOSE, "Cooler:"],
  ["what two lines start with, further in", [{ name: "Ice", description: "Cubes: clear" }, { name: "Ice: cubes" }], "Ice: cub"],
  /* The text is fetched by name, so it could be the other one's. */
  [
    "a line whose name another skill has too",
    [{ name: "Ice", description: "Cubes." }, { name: "ice", description: "Flakes." }],
    "Ice: Flakes.",
  ],
])("%s is refused instead of guessed", async (_what, skills, skill) => {
  const { told, saved } = await loadFrom(skills, { skill });
  expect(told[0]).toContain("no skill by that name");
  expect(saved).toEqual([{ name: skill, ok: false }]);
});
