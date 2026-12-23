import { TROUBLESHOOTING_SKILLS } from "./troubleshooting";
import type { BuiltinSkill } from "./types";
import { PARTS_SKILL, WARRANTY_SKILL } from "./warrantyAndParts";

export type { BuiltinSkill } from "./types";

/**
 * FES AI's built-in FM know-how: skills every user gets, free or paid,
 * without installing anything. They ride the same load_skill gateway as
 * store and custom skills (convex/inference/skills.ts): only name and
 * description go in the prompt, and the model pulls the text on demand.
 */
export const BUILTIN_SKILLS: readonly BuiltinSkill[] = [
  ...TROUBLESHOOTING_SKILLS,
  WARRANTY_SKILL,
  PARTS_SKILL,
];

const key = (name: string) => name.trim().toLowerCase();

const BY_NAME = new Map(BUILTIN_SKILLS.map((skill) => [key(skill.name), skill]));

/** Resolve a built-in skill's text by name (case-insensitive), or null. */
export function findBuiltinSkill(
  name: string,
): { name: string; instructions: string } | null {
  const skill = BY_NAME.get(key(name));
  return skill ? { name: skill.name, instructions: skill.instructions } : null;
}

/**
 * The turn's skill list: built-ins first, then the user's own skills. A user
 * skill that shares a built-in's name is dropped so a load always resolves
 * to the built-in and the list never shows two entries with one name.
 */
export function withBuiltinSkills<T extends { name: string }>(
  userSkills: readonly T[],
): ({ name: string; description?: string } | T)[] {
  return [
    ...BUILTIN_SKILLS.map(({ name, description }) => ({ name, description })),
    ...userSkills.filter((skill) => !BY_NAME.has(key(skill.name))),
  ];
}
