import { describe, expect, test } from "bun:test";
import type { Tool } from "ai";

import { applyAgentToolPolicy, filterSkillsForAgent } from "../convex/agentKit/policy";
import type { ResolvedAgent } from "../convex/agentKit/spec";
import { STARTER_AGENTS } from "../convex/agentKit/starters";
import {
  BUILTIN_SKILLS,
  findBuiltinSkill,
  withBuiltinSkills,
} from "../convex/builtinSkills";
import { createLoadSkillTool, LOAD_SKILL_NAME } from "../convex/inference/skills";
import { buildSystemPrompt } from "../convex/prompts";

/* The system prompt tells every chat to load the matching built-in FM
   playbook before working. A chat running as an agent must be able to do
   that too, and must still reach only the user skills its recipe names. */

const USER_SKILLS = [
  { name: "Menu Costing", instructions: "Cost each plate." },
  { name: "Payroll Notes", instructions: "Private payroll rules." },
];

function custom(skills: string[]): ResolvedAgent {
  return {
    key: "agent123",
    source: "user",
    version: 1,
    name: "Night Crew",
    instructions: "Help the night crew.",
    tools: { builtin: [], integrations: [] },
    skills,
    permissions: { mode: "read_only" },
    trigger: { kind: "chat" },
  };
}

/** The skill list and gateway a turn builds for this agent, as
 *  inference/stream.ts does it. */
function turnFor(agent: ResolvedAgent) {
  const skills = withBuiltinSkills(
    filterSkillsForAgent(USER_SKILLS, agent).map(({ name }) => ({ name })),
  );
  const tools = applyAgentToolPolicy(agent, {
    [LOAD_SKILL_NAME]: createLoadSkillTool({
      skills,
      fetchSkill: async (name) =>
        findBuiltinSkill(name) ??
        USER_SKILLS.find((skill) => skill.name === name) ??
        null,
      onLoaded: async () => {},
    }),
  });
  const load = async (skill: string) => {
    const tool: Tool | undefined = tools[LOAD_SKILL_NAME];
    if (!tool?.execute) return null;
    return String(await tool.execute({ skill }, { toolCallId: "t", messages: [] } as never));
  };
  return { prompt: buildSystemPrompt({ search: false, now: 0, skills }), load };
}

describe("built-in playbooks in agent chats", () => {
  for (const agent of [...STARTER_AGENTS, custom([])]) {
    test(`${agent.name} can load every playbook its prompt lists`, async () => {
      const { prompt, load } = turnFor(agent);
      for (const playbook of BUILTIN_SKILLS) {
        expect(prompt).toContain(playbook.name);
        expect(await load(playbook.name)).toContain(playbook.instructions);
      }
    });
  }
});

describe("the recipe still limits the user's own skills", () => {
  test("an agent that names no skill cannot load one", async () => {
    const { prompt, load } = turnFor(custom([]));
    expect(prompt).not.toContain("Payroll Notes");
    expect(await load("Payroll Notes")).toMatch(/no skill by that name/);
  });

  test("an agent loads the skill it names and no other", async () => {
    const { load } = turnFor(custom(["menu costing"]));
    expect(await load("Menu Costing")).toContain("Cost each plate.");
    const refused = await load("Payroll Notes");
    expect(refused).toMatch(/no skill by that name/);
    expect(refused).not.toContain("Private payroll rules.");
  });
});
