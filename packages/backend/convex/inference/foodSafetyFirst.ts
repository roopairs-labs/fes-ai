import { findBuiltinSkill } from "../builtinSkills";
import { reportsWarmFood } from "./warmCooler";

/* A warm cooler with food in it leads with food safety. That is an emergency
   rule, so on a reply shaped by a person's own skill the app sees to it instead
   of leaving it to the model. A message that gets our fixed smoke or fire reply
   never reaches this: that reply goes out with no model (stream.ts). */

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

/** A reply that opens on getting people safe keeps that first. Ours follows it. */
const EMERGENCY_OPENING =
  /^\W{0,8}(?:(?:please )?(?:leave the building|get (?:(?:everyone|everybody) )?(?:out|outside)\b|call 911|evacuate|do not touch|don'?t touch|do not put water|turn (?:it|the [a-z]+) off)|(?:salgan?|salga|saquen|eval?c[uú]en|llamen? (?:al )?911|no (?:lo )?toquen?|no (?:le )?echen agua|apaguen?)\b)/i;
export const opensOnEmergency = (text: string) => EMERGENCY_OPENING.test(text) || /\b911\b/.test(text.slice(0, 160));

/** Whether the warm cooler is in the latest message, only in what came before
 *  it, or in neither. */
export function warmCoolerTurn(said: readonly string[]): "latest" | "before" | null {
  const [latest = "", before = ""] = said.slice(-2).reverse();
  if (reportsWarmFood(latest)) return "latest";
  // Reported before: does this message report more trouble with it?
  if (reportsWarmFood(before)) return reportsWarmFood(`cooler\n${latest}`) ? "latest" : "before";
  // The cooler can be named in one message and read out in the other.
  return reportsWarmFood(`${before}\n${latest}`) ? "latest" : null;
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
  /** The reply opened on an emergency, so our line goes after it. */
  let follows = false;
  /** Lets the held opening go, with our line first where it is due. */
  const open = () => {
    const text = held;
    held = "";
    holding = false;
    owed &&= !opensWithFoodSafety(text);
    follows = opensOnEmergency(text);
    if (!owed || !used || follows) return text;
    owed = false;
    return `${line}\n\n${text}`;
  };
  /** Our line for the end of a reply that opened on an emergency. */
  const after = () => {
    if (!follows || !owed || !used) return "";
    owed = false;
    return `\n\n${line}`;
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
      return held.length >= OPENING || opensWithFoodSafety(held) || opensOnEmergency(held) ? open() : "";
    },
    /** No more text is coming: what was held, and our line if it waited. */
    end(): string {
      return (held.trim() ? open() : "") + after();
    },
    /** A new model step. One that follows a skill loaded after the reply had
     *  started gets the line ahead of what the skill produces. */
    step(): string {
      if (holding || follows || !owed || !used) return "";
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
