import { isOnSomeone, isUnderTheHood, reportsFire } from "./fireTalk";

/* No reply about smoke or fire may send someone to a breaker, a panel, a plug
   or a switch, or back inside. The rules in prompts.ts say so too, but a small
   model broke them on the live site, so a clear report gets our own words and
   no model is asked. The steps come from the sources listed in prompts.ts. */

const REPLY = {
  en: {
    out: "**Get everyone out now, then call 911 from outside.**",
    person: "- If someone's clothes or hair are on fire: stop, drop and roll, then cool the burn with running water.",
    hood: "- On your way out, pull the hood system's manual pull station if you can reach it safely.",
    steps: [
      "- Stay out until the fire department says it's safe. Don't go back in for anything, the breaker included.",
      "- Don't touch the equipment, and never put water on burning oil or grease.",
      "- If someone is still inside, tell the 911 operator where they are.",
    ],
    after:
      "Once the fire department clears it, don't use the equipment until a qualified technician has checked it. I can help you find a Service Company then.",
  },
  es: {
    out: "**Saquen a todos ahora y llamen al 911 desde afuera.**",
    person:
      "- Si a alguien se le prende la ropa o el pelo: que se detenga, se tire al piso y ruede, y luego enfríe la quemadura con agua corriente.",
    hood: "- Al salir, jalen la estación manual del sistema contra incendios de la campana si pueden alcanzarla sin peligro.",
    steps: [
      "- Quédense afuera hasta que los bomberos digan que es seguro. No vuelvan a entrar por nada, ni siquiera por el breaker.",
      "- No toquen el equipo y nunca le echen agua al aceite o la grasa en llamas.",
      "- Si alguien sigue adentro, díganle al operador del 911 dónde está.",
    ],
    after:
      "Cuando los bomberos den permiso, no usen el equipo hasta que lo revise un técnico calificado. Después puedo ayudarles a encontrar una Service Company.",
  },
};

const SPANISH = /[\u00bf\u00a1\u00f1]|\b(?:el|la|los|las|de|del|que|hay|en|un|una|mi|y|al|se|esta|está|sale|humo|fuego|incendio|llamas|cocina)\b/giu;
const ENGLISH = /\b(?:the|is|are|a|an|of|to|and|from|my|in|on|it|i|we|you|there|theres|smoke|fire|do|what|out|kitchen)\b/gi;
const count = (text: string, words: RegExp) => text.match(words)?.length ?? 0;

/** STUB: the real patterns are written elsewhere and replace everything from here to fireReply. */
const TALKS_OF_FIRE = /smoke|fire|humo|fuego/i;
const UNSAFE = /breaker|unplug/i;
const OUR_WORDS =
  "If there is smoke or fire now, stay away from the breaker and the equipment, get everyone out and call 911.";

/** said: everything the person wrote in this chat, oldest first, the latest last. */
export function createFireGuard(
  said: readonly string[],
  { silent = false }: { silent?: boolean } = {},
): { push(delta: string): string; end(): string } {
  const on = said.some((message) => TALKS_OF_FIRE.test(message));
  let waiting = "";
  let closed = false;
  const release = (sentences: string[]) => {
    let shown = "";
    for (const sentence of sentences) {
      if (UNSAFE.test(sentence)) {
        closed = true;
        return silent ? shown : shown + OUR_WORDS;
      }
      shown += sentence;
    }
    return shown;
  };
  return {
    push(delta) {
      if (!on) return delta;
      if (closed) return "";
      const sentences = (waiting + delta).split(/(?<=[.!?\n])/);
      waiting = /[.!?\n]$/.test(sentences.at(-1) ?? "") ? "" : (sentences.pop() ?? "");
      return release(sentences);
    },
    end() {
      const rest = waiting;
      waiting = "";
      return closed ? "" : release([rest]);
    },
  };
}

/** Whether a whole text may be shown as it is. */
export function passesFireGuard(said: readonly string[], text: string): boolean {
  return !said.some((message) => TALKS_OF_FIRE.test(message)) || !UNSAFE.test(text);
}

/** Our own answer for someone who clearly reports smoke or fire, or null when
 *  the model should answer. */
export function fireReply(message: string): string | null {
  if (!reportsFire(message)) return null;
  const { out, person, hood, steps, after } = REPLY[count(message, SPANISH) > count(message, ENGLISH) ? "es" : "en"];
  const list = [...(isOnSomeone(message) ? [person] : []), ...(isUnderTheHood(message) ? [hood] : []), ...steps];
  return [out, list.join("\n"), after].join("\n\n");
}
