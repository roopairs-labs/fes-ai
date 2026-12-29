import type { ModelMessage } from "ai";

import { findBuiltinSkill } from "../builtinSkills";
import { toContentParts } from "./attachments";
import { fireTopic, speaksOfShock } from "./fireTalk";
import { hasEmergencySearchTerms } from "./searchSafety";

/* A reminder of the person's own skills, sent beside their latest message.
   Listed only in the system prompt, under some 12,000 tokens of instructions,
   the free model loaded one about one time in ten. It is on the person's side of
   the chat on purpose: a skill's name and description are their words, so they
   get their authority and no more. */

export const OWN_SKILLS_INTRO =
  "My skills. Check them against my message first. If I'm asking you to write, make or handle what one is for, your first step is load_skill with its exact name. Don't write it from memory: the format is mine. A question about the subject, or a different kind of message, uses none. If my message is also about equipment or a warranty or parts, the playbook still applies: load both in that first step. Emergencies load nothing.";

/* Warm refrigeration is an emergency rule too (food safety comes first), and a
   free model that loaded "write three lines, nothing else" left that line out.
   A wrong match here only means no reminder, so these match widely. */
const COLD_UNIT = /\b(?:walk[- ]?in|reach[- ]?in|cooler|freezer|fridge|refrigerator|prep table|lowboy)\b/i;
const RUNNING_WARM =
  /\b(?:warm(?:er|ing)?|(?:not|isn'?t|stopped|won'?t) (?:cold|cool(?:ing)?|holding|hold temp)|thaw(?:ed|ing)?|too hot)\b/i;
/** A reading above 41F, and not a price, a time or a ZIP. */
const HIGH_READING = /(?<![$\d.:])\b(?:4[2-9]|[5-9]\d)\b(?![:\d])/;
const FREEZER_READING = /\bfreezer\b[^.?!\n]*(?<![$\d.:])\b(?:1[5-9]|[23]\d|4[01])\s*(?:°|degrees|f\b)/i;

const runningWarm = (text: string) =>
  (COLD_UNIT.test(text) && (RUNNING_WARM.test(text) || HIGH_READING.test(text))) || FREEZER_READING.test(text);

/** What the emergency rules cover and the checks above don't read: pilot and
 *  burner trouble, refrigerant, bypassing a safety part, symptoms and injuries,
 *  and the Spanish for gas and injuries. */
const ALSO_UNSAFE =
  /\b(?:pilot|relight\w*|flames?|flare[- ]?ups?|flared up|won'?t stay lit|bypass\w*|refrigerant|freon|propane|headaches?|nause\w*|unconscious|faint\w*|collapsed|seizure|not breathing|can'?t breathe|trouble breathing|not responding|heart attack|stroke|a gas|fuga de gas|escape de gas|mon[oó]xido|a quemado|prendid[oa]s?|sangr\w+|desmay\w*|no (?:puede )?respira\w*|herid[oa]s?|mare[oa]d?[oa]?s?)\b/i;

/** Smoke, fire, gas, shock, injury or a warm cooler. */
const mayBeUnsafe = (text: string) =>
  hasEmergencySearchTerms(text) || fireTopic(text) !== null || speaksOfShock(text) || ALSO_UNSAFE.test(text) || runningWarm(text);

type TurnSkill = { name: string; description?: string; mentioned?: boolean; instructions?: string };

/** A skill's words on one line, so they can't look like the next part of what
 *  the model is told. */
export const oneLine = (text: string) => text.replace(/[\s\u0085]+/g, " ");

/** One line of the note, which nothing in it can close or add a tag to. */
const noteLine = ({ name, description }: TurnSkill) =>
  oneLine(`- ${description ? `${name}: ${description}` : name}`).replace(/<(?=[a-z_!/]|\s*\/)/gi, "‹");

/**
 * The reminder for this turn, or null when there is nothing to remind of.
 * Built-in playbooks have their own instruction, and a skill already in the
 * prompt has nothing to load. `said` is what the person wrote, oldest first:
 * around an emergency or a warm cooler the model is sent exactly what it was
 * sent before.
 */
export function ownSkillsNote(skills: readonly TurnSkill[], said: readonly string[]): string | null {
  if (said.slice(-2).some(mayBeUnsafe)) return null;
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
