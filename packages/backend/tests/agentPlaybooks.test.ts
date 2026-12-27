import { expect, test } from "bun:test";

import { applyAgentToolPolicy } from "../convex/agentKit/policy";
import { STARTER_AGENTS } from "../convex/agentKit/starters";
import {
  BUILTIN_SKILLS,
  findBuiltinSkill,
  withBuiltinSkills,
} from "../convex/builtinSkills";
import { createLoadSkillTool, LOAD_SKILL_NAME } from "../convex/inference/skills";
import { buildSystemPrompt } from "../convex/prompts";

/* The system prompt tells every chat to load the matching built-in FM
   playbook before working, so each starter agent has to be able to open every
   one it lists. What else an agent may load is covered in
   convex/agentKit/agentSkills.test.ts. */

const skills = withBuiltinSkills([]);
const prompt = buildSystemPrompt({ search: false, now: 0, skills });

for (const agent of STARTER_AGENTS) {
  test(`${agent.name} can load every playbook its prompt lists`, async () => {
    const tools = applyAgentToolPolicy(agent, {
      [LOAD_SKILL_NAME]: createLoadSkillTool({
        skills,
        fetchSkill: async (name) => findBuiltinSkill(name),
        onLoaded: async () => {},
      }),
    });
    const load = tools[LOAD_SKILL_NAME]?.execute;
    expect(load).toBeDefined();
    for (const playbook of BUILTIN_SKILLS) {
      expect(prompt).toContain(playbook.name);
      const result = await load!({ skill: playbook.name }, { toolCallId: "t", messages: [] } as never);
      expect(String(result)).toContain(playbook.instructions);
    }
  });
}
