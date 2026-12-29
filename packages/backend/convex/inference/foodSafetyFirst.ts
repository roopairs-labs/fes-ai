import { findBuiltinSkill } from "../builtinSkills";
import { fireTopic, speaksOfShock } from "./fireTalk";
import { hasEmergencySearchTerms } from "./searchSafety";
import { reportsWarmCooler } from "./warmCooler";

/* A warm cooler with food in it leads with food safety. That is an emergency
   rule, so on a reply shaped by a person's own skill the app sees to it instead
   of leaving it to the model. */

/** The walk-in playbook's food-safety steps, as one paragraph. */
export const FOOD_SAFETY_LINE = {
  en: "**Food safety first:** move or isolate the product and check product temperatures with a probe thermometer, not just the unit's display. If product has been above 41F (or a freezer has thawed) for an unknown or long time, follow your local health department's food-safety rules for discarding it. When in doubt, throw it out.",
  es: "**Primero la seguridad de los alimentos:** muevan o aíslen el producto y midan su temperatura con un termómetro de sonda, no solo con la pantalla del equipo. Si el producto ha estado por encima de 41F (o un congelador se descongeló) por un tiempo largo o desconocido, sigan las reglas de su departamento de salud para desecharlo. Ante la duda, tírenlo.",
};

/** How much of a reply counts as its opening, and so how much is held to read. */
const OPENING = 600;
const CHECKS = /\b(?:probe|thermometer|(?:product|food|internal) temp\w*|term[oó]metro|temperatura del producto)/i;
const DISCARDS =
  /\b(?:discard\w*|thr[oe]wn? (?:it |them )?out|toss\w*|health department|desech\w*|t[ií]r(?:e|en|a|ar)(?:l[oa]s?)?\b|departamento de salud)/i;
/** What a first line that is about the food says. */
const ABOUT_FOOD =
  /\bfood safety\b|\bprobe\b|\bthermometer\b|\b(?:move|isolate|check|protect|save|secure|get)\b.{0,60}\b(?:food|product)\b|\b(?:discard|throw)\b|seguridad de los alimentos|\b(?:muevan?|mueve|a[ií]sl\w+|revisen?|protejan?|saquen?)\b.{0,60}(?:producto|comida|alimentos)/i;
/** A heading, a lead-in or a short sentence, which may come before that line. */
const LEAD_IN = /^#|:$|^[^.!?]{0,80}[.!]$/;

/** Whether the reply starts on food safety, not only gets to it. */
export function opensWithFoodSafety(text: string) {
  const opening = text.slice(0, OPENING);
  if (!CHECKS.test(opening) || !DISCARDS.test(opening)) return false;
  const lines = opening
    .split("\n")
    .map((line) => line.replace(/[*_>]/g, "").replace(/^\s*(?:\d+[.)]|[-•])\s+/, "").trim())
    .filter(Boolean);
  for (const line of lines) {
    if (ABOUT_FOOD.test(line.slice(0, 200))) return true;
    if (!LEAD_IN.test(line)) return false;
  }
  return false;
}

/** Gas, fire, smoke, shock and injury replies open with their own line, which
 *  nothing may go ahead of. */
const INJURY_OR_GAS =
  /\b(?:a gas|fuga de gas|mon[oó]xido|a quemado|humo|fuego|sangr\w+|desmay\w*|no respira\w*|unconscious|not breathing|headaches?|nause\w*)\b/i;
const hasOwnFirstLine = (text: string) =>
  fireTopic(text) !== null ||
  speaksOfShock(text) ||
  // A temperature alarm is no emergency of this kind; the others name what set it off.
  hasEmergencySearchTerms(text.replace(/\balarm\b/gi, "")) ||
  INJURY_OR_GAS.test(text);

/** A message that reads out what the one beside it was about: "it's at 50". */
const POINTS_BACK = /^\W*(?:it(?:'?s| is| says| reads| shows)?|now|at|reading|reads|temp)\b/i;

/** Whether the warm cooler is in the latest message, in the one before it, or in neither. */
export function warmCoolerTurn(said: readonly string[]): "latest" | "before" | null {
  const [latest = "", before = ""] = said.slice(-2).reverse();
  if (said.slice(-2).some(hasOwnFirstLine)) return null;
  if (reportsWarmCooler(latest)) return "latest";
  // A follow-up with no reading of its own is still about that cooler.
  if (reportsWarmCooler(before)) return /\d/.test(latest) ? null : "before";
  // The cooler can be named in one message and read out in the other.
  const split = [latest, before].some((text) => POINTS_BACK.test(text));
  return split && reportsWarmCooler(`${before}\n${latest}`) ? "latest" : null;
}

const spanish = (text: string) =>
  /\b(?:el|la|mi|cuarto|nevera|est[aá]|caliente|grados|congelador)\b/i.test(text) && !/\b(?:the|is|my|and)\b/i.test(text);

/** Tools whose result is shown as part of the reply. */
const SHOWS_A_CARD = /^(?:create|edit|generate)/;

type Named = { name: string };

/**
 * Sits between a reply's text and the person. On a warm-cooler turn of someone
 * with skills of their own, the opening of the reply is held until it can be
 * read. If it doesn't start on food safety and one of their skills is in play,
 * our line goes ahead of it. Every other turn passes straight through.
 */
export function createFoodSafetyFirst(said: readonly string[]) {
  const warm = warmCoolerTurn(said);
  const latest = said.at(-1) ?? "";
  const line = FOOD_SAFETY_LINE[spanish(latest) ? "es" : "en"];
  const theirs = ({ name }: Named) => !findBuiltinSkill(name);
  /** The opening is still being held. */
  let holding = false;
  /** The person has not yet been given food safety by the reply or by us. */
  let owed = false;
  /** One of their skills is part of this reply. */
  let used = false;
  let held = "";
  /** Lets the held opening go, with our line first where it is due. */
  const open = () => {
    const text = held;
    held = "";
    holding = false;
    owed &&= !opensWithFoodSafety(text);
    if (!owed || !used) return text;
    owed = false;
    return `${line}\n\n${text}`;
  };
  return {
    /** The skills this turn can load, and those already in its prompt. */
    watch(listed: readonly Named[], preloaded: readonly Named[]) {
      holding = owed = warm !== null && listed.some(theirs);
      // A skill tagged earlier stays in the prompt, so on a follow-up it counts
      // only when this message asks for it again.
      used ||= preloaded.some(
        (skill) => theirs(skill) && (warm === "latest" || latest.toLowerCase().includes(skill.name.toLowerCase())),
      );
    },
    /** A skill the model loaded. */
    loaded(skill: Named & { ok: boolean }) {
      used ||= skill.ok && theirs(skill);
    },
    /** Text on its way to the person: what of it they may see now. */
    push(text: string): string {
      if (!holding) return text;
      held += text;
      return held.length >= OPENING || opensWithFoodSafety(held) ? open() : "";
    },
    /** No more text is coming: what was held. */
    end(): string {
      return held.trim() ? open() : "";
    },
    /** A new model step. One that follows a skill loaded after the reply had
     *  started gets the line ahead of what the skill produces. */
    step(): string {
      if (holding || !owed || !used) return "";
      owed = false;
      return `\n\n${line}\n\n`;
    },
    /** A tool call. A card must not land ahead of text being held, or of the line. */
    toolCall(toolName: string): string {
      if (!holding || toolName === "load_skill") return "";
      if (!held.trim() && !(used && SHOWS_A_CARD.test(toolName))) return "";
      return open();
    },
    /** Whether the reply holds no words but ours. */
    nothingElse(text: string) {
      return !text.replace(line, "").trim();
    },
  };
}
