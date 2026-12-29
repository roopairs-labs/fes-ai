import { findBuiltinSkill } from "../builtinSkills";
import { mayBeUnsafe, namesASubject, safeLine } from "./ownSkillsNote";
import { reportsWarmFood } from "./warmCooler";

/* On a message about trouble, a person's own skill is not used at all, so the
   reply is the one the same message gets with no skill. A small model follows a
   skill's words over the emergency rules, so those words never reach it.
   Built-in playbooks are not touched. */

/** Chemicals, and burns and injuries the other checks don't read. Wide on
 *  purpose: a miss lets a skill shape the reply. */
const ALSO_HARM =
  /\b(?:chemicals?|bleach|degreaser|injur\p{L}*|burn(?:s|ed|t)?|scald\p{L}*|slipped|fell (?:down|off)|broke (?:my|his|her|their)|sprain\p{L}*|cut (?:myself|himself|herself|themselves)|allergic|there'?s gas|qu[ií]mic\p{L}*|cloro|amon[ií]aco|quem(?:[oóéa]|aron|ad[oa]s?|aduras?)|descarga el[eé]ctrica|se cort[oó])(?!\p{L})/iu;

const mayBeHarm = (text: string) => mayBeUnsafe(text) || ALSO_HARM.test(text);

/** Whether the latest two messages report a warm cooler or any sign of harm. */
export function inTrouble(said: readonly string[]) {
  const recent = said.slice(-2);
  // A cooler can be named in one message and read out in the next.
  return [...recent, recent.join("\n")].some(reportsWarmFood) || recent.some(mayBeHarm);
}

const spanish = (text: string) =>
  /\b(?:el|la|mi|cuarto|nevera|est[aá]|caliente|grados|congelador)\b/i.test(text) && !/\b(?:the|is|my|and)\b/i.test(text);

/** A skill's name is the person's words: one line, with no markdown of its own. */
const shownName = (name: string) => safeLine(name).replace(/[\\`*_[\]()#|~]/g, "\\$&");

/** The short line that says which of their skills a reply left out. */
function leftOut(names: string[], latest: string) {
  if (names.length === 0) return "";
  const isSpanish = spanish(latest);
  const [last, ...rest] = [...names].reverse();
  const list = rest.length > 0 ? `${rest.reverse().join(", ")} ${isSpanish ? "y" : "and"} ${last}` : last;
  if (isSpanish) {
    return `No usé ${rest.length > 0 ? "tus habilidades" : "tu habilidad"} ${list} aquí, porque la seguridad va primero.`;
  }
  return `I didn't use your ${rest.length > 0 ? "skills" : "skill"} ${list} here, because safety comes first.`;
}

type OwnSkill = { name: string; description?: string; mentioned?: boolean; instructions?: string };

/**
 * The skills of their own this turn may use, and what to tell them when some
 * were left out. A skill counts as left out when the latest message asks for it,
 * or reports the trouble while the skill is tagged or in the agent's recipe.
 */
export function holdOwnSkills<Skill extends OwnSkill>(installed: Skill[], said: readonly string[]) {
  if (!inTrouble(said)) return { skills: installed, names: [], notice: "" };
  const latest = said.at(-1) ?? "";
  const reportsIt = inTrouble([latest]);
  const asked = installed.filter(
    (skill) =>
      !findBuiltinSkill(skill.name) &&
      (latest.toLowerCase().includes(skill.name.toLowerCase()) ||
        namesASubject([skill], latest) ||
        (reportsIt && Boolean(skill.mentioned && skill.instructions))),
  );
  const none: Skill[] = [];
  return {
    skills: none,
    names: installed.map(({ name }) => name.trim().toLowerCase()),
    notice: leftOut([...new Set(asked.map(({ name }) => shownName(name)))], latest),
  };
}
