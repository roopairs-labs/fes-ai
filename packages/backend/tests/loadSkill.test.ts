import { expect, test } from "bun:test";
import { generateText, stepCountIs } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import { createLoadSkillTool, LOAD_SKILL_NAME } from "../convex/inference/skills";

/* Through the AI SDK's own tool loop: a scripted model asks for a skill with
   something that isn't text, then with its name. */

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

async function loadSkills(...inputs: unknown[]) {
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
        skills: [{ name: "Finding parts" }],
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
