import type { ModelMessage } from "ai";

import { findBuiltinSkill } from "../builtinSkills";
import { toContentParts } from "./attachments";
import { fireTopic, speaksOfShock } from "./fireTalk";
import { hasEmergencySearchTerms } from "./searchSafety";
import { mayBeWarmFood, namesFoodOrStorage } from "./warmCooler";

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
export const mayBeUnsafe = (text: string) =>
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

/** Words that say little about what a skill is for. */
const TELLS_NOTHING = new Set(
  "the and for use used when asked how write our are way need them that this with what you your after into has have been just anything goes coming format style test from about like make get can not was all any its who stuff".split(" "),
);
/** The words of a text that could name a subject, "notes" read as "note". */
const subjectWords = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !TELLS_NOTHING.has(word)).map((word) => word.replace(/s$/, ""));

/** Whether the message names what one of these skills is for. */
export function namesASubject(skills: readonly TurnSkill[], message: string) {
  const said = new Set(subjectWords(message));
  return skills.some(({ name, description }) => subjectWords(`${name} ${description ?? ""}`).some((word) => said.has(word)));
}

/**
 * The reminder for this turn, or null when there is nothing to remind of.
 * Built-in playbooks have their own instruction, and a skill already in the
 * prompt has nothing to load. `said` is what the person wrote, oldest first.
 * Around an emergency or a warm cooler the model is sent exactly what it was
 * sent before, and so it is around food or cold storage, unless the latest
 * message names what a skill is for and has no number in it.
 */
export function ownSkillsNote(skills: readonly TurnSkill[], said: readonly string[]): string | null {
  const recent = said.slice(-2);
  // A cooler can be named in one message and read out in the next.
  const together = recent.join("\n");
  if (recent.some(mayBeUnsafe) || mayBeWarmFood(together)) return null;
  const mine = skills.filter((skill) => !findBuiltinSkill(skill.name) && !(skill.mentioned && skill.instructions));
  const latest = said.at(-1) ?? "";
  if (namesFoodOrStorage(together) && (/\d/.test(latest) || !namesASubject(mine, latest))) return null;
  return mine.length > 0 ? ["<my_skills>", OWN_SKILLS_INTRO, ...mine.map(noteLine), "</my_skills>"].join("\n") : null;
}

/** The same messages, with the reminder ahead of the latest one from the person. */
export function withOwnSkillsNote(messages: ModelMessage[], note: string | null): ModelMessage[] {
  const at = messages.findLastIndex((message) => message.role === "user");
  const latest = messages[at];
  if (!note || latest?.role !== "user") return messages;
  return messages.with(at, { ...latest, content: [{ type: "text", text: note }, ...toContentParts(latest.content)] });
}
