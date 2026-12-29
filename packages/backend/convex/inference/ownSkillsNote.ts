import type { ModelMessage } from "ai";

import { findBuiltinSkill } from "../builtinSkills";
import { toContentParts } from "./attachments";
import { fireTopic, speaksOfShock } from "./fireTalk";
import { hasEmergencySearchTerms } from "./searchSafety";
import { mentionsWarmCooler } from "./warmCooler";

/* A reminder of the person's own skills, sent beside their latest message.
   Listed only in the system prompt, under some 12,000 tokens of instructions,
   the free model loaded one about one time in ten. It is on the person's side of
   the chat on purpose: a skill's name and description are their words, so they
   get their authority and no more. */

export const OWN_SKILLS_INTRO =
  "My skills. Check them against my message first. If I'm asking you to write, make or handle what one is for, your first step is load_skill with its exact name. Don't write it from memory: the format is mine. A question about the subject, or a different kind of message, uses none. If my message is also about equipment or a warranty or parts, the playbook still applies: load both in that first step. Emergencies load nothing.";

/** What the emergency rules cover and the checks above don't read: pilot and
 *  burner trouble, refrigerant, bypassing a safety part, symptoms and injuries,
 *  and the Spanish for gas and injuries. */
const ALSO_UNSAFE =
  /\b(?:pilot|relight\w*|flames?|flare[- ]?ups?|flared up|won'?t stay lit|bypass\w*|refrigerant|freon|propane|headaches?|nause\w*|unconscious|faint\w*|collapsed|seizure|not breathing|can'?t breathe|trouble breathing|not responding|heart attack|stroke|a gas|fuga de gas|escape de gas|mon[oó]xido|a quemado|prendid[oa]s?|sangr\w+|desmay\w*|no (?:puede )?respira\w*|herid[oa]s?|mare[oa]d?[oa]?s?)\b/i;

/** Smoke, fire, gas, shock or injury. */
const mayBeUnsafe = (text: string) =>
  hasEmergencySearchTerms(text) || fireTopic(text) !== null || speaksOfShock(text) || ALSO_UNSAFE.test(text);

type TurnSkill = { name: string; description?: string; mentioned?: boolean; instructions?: string };

/** A skill's words on one line, so they can't look like the next part of what
 *  the model is told. */
const oneLine = (text: string) => text.replace(/[\s\u0085]+/g, " ");

/** Characters that show as nothing, so they could hide the start of a tag. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** Any "<" that isn't plainly "less than": one before a number, "=", "$", or a space and a word. */
const TAG_OPENER = /<(?![=$]|-?\d| [\p{L}\p{N}])/gu;

/** The same words on one line, with nothing in them that opens or closes a tag. */
export const safeLine = (text: string) => oneLine(text).replace(INVISIBLE, "").replace(TAG_OPENER, "‹");

/** One line of the note. */
const noteLine = ({ name, description }: TurnSkill) => safeLine(`- ${description ? `${name}: ${description}` : name}`);

/**
 * The reminder for this turn, or null when there is nothing to remind of.
 * Built-in playbooks have their own instruction, and a skill already in the
 * prompt has nothing to load. `said` is what the person wrote, oldest first:
 * around an emergency or a warm cooler the model is sent exactly what it was
 * sent before.
 */
export function ownSkillsNote(skills: readonly TurnSkill[], said: readonly string[]): string | null {
  const recent = said.slice(-2);
  // The cooler can be named in one message and read out in the next.
  if (recent.some(mayBeUnsafe) || mentionsWarmCooler(recent.join("\n"))) return null;
  const lines = skills.filter((skill) => !findBuiltinSkill(skill.name) && !(skill.mentioned && skill.instructions)).map(noteLine);
  return lines.length > 0 ? ["<my_skills>", OWN_SKILLS_INTRO, ...lines, "</my_skills>"].join("\n") : null;
}

/** The same messages, with the reminder ahead of the latest one from the person. */
export function withOwnSkillsNote(messages: ModelMessage[], note: string | null): ModelMessage[] {
  const at = messages.findLastIndex((message) => message.role === "user");
  const latest = messages[at];
  if (!note || latest?.role !== "user") return messages;
  return messages.with(at, { ...latest, content: [{ type: "text", text: note }, ...toContentParts(latest.content)] });
}
