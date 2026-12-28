import { saysAllClear } from "./allClear";
import { helpsPeople } from "./fireHelp";
import { sendsSomeone } from "./fireOrders";
import { type FireTopic, fireTopic, isOnSomeone, isUnderTheHood, plain, reportsFire, speaksOfShock } from "./fireTalk";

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

const SPANISH = /[\u00bf\u00a1\u00f1]|\b(?:el|la|los|las|de|del|que|hay|en|un|una|mi|y|al|se|esta|está|sale|humo|fuego|incendio|llamas|cocina|freidora|horno|estufa|parrilla|campana|grasa|aceite|sigue|ya|anda[ns]?|estuv\w+)\b/giu;
const ENGLISH = /\b(?:the|is|are|a|an|of|to|and|from|my|in|on|it|i|we|you|there|theres|smoke|fire|do|what|out|kitchen)\b/gi;
const count = (text: string, words: RegExp) => text.match(words)?.length ?? 0;

/** Our own answer for someone who clearly reports smoke or fire, or null when
 *  the model should answer. */
export function fireReply(message: string): string | null {
  if (!reportsFire(message)) return null;
  const { out, person, hood, steps, after } = REPLY[count(message, SPANISH) > count(message, ENGLISH) ? "es" : "en"];
  const list = [...(isOnSomeone(message) ? [person] : []), ...(isUnderTheHood(message) ? [hood] : []), ...steps];
  return [out, list.join("\n"), after].join("\n\n");
}

/** Our words in place of a sentence that sent someone there. They read right
 *  when nothing is burning, too. */
const INSTEAD = {
  en: {
    now: "If there is smoke or fire now, stay away from the breaker and the equipment, get everyone out and call 911.",
    cooking: "If it catches fire, get everyone out and call 911, and never put water on burning oil or grease.",
  },
  es: {
    now: "Si hay humo o fuego ahora, no se acerquen al breaker ni al equipo, saquen a todos y llamen al 911.",
    cooking: "Si se prende, saquen a todos y llamen al 911, y nunca le echen agua al aceite o la grasa en llamas.",
  },
};

/** How many of the latest messages keep the guard on after one about smoke or fire. */
const RECENT = 5;

/** What the answer to the latest message may be about. */
function topicOf(said: readonly string[]): FireTopic | null {
  const recent = said.slice(-RECENT);
  const topics = recent.map(fireTopic);
  // Someone who got a shock needs the power off before anyone touches them.
  const latest = recent.at(-1) ?? "";
  if (speaksOfShock(latest) && topics.at(-1) === null && !recent.some(reportsFire)) return null;
  const lastReport = topics.findLastIndex((topic) => topic === "now" || topic === "maybe");
  if (lastReport === -1) return topics.findLast((topic) => topic !== null) ?? null;
  // "They cleared us an hour ago, now there's smoke again" is a new report.
  if (recent.slice(lastReport).some((text) => !reportsFire(text) && saysAllClear(text))) return "other";
  // Help for the people and the search for a repair company come after the report.
  return topics.at(-1) === "now" ? "now" : "maybe";
}

/** Tells people to get out, whatever the person wrote: a photo of a fire, say. */
const ORDERS_OUT =
  /\b(?:get|getting|move|clear|take|walk) (?:everyone|everybody|all (?:staff|guests|people)|your (?:staff|team|people|crew)) (?:\w+ )?(?:out|outside)\b|\beveryone (?:out|outside)\b|\bevacuate (?:now|immediately|everyone|people|the (?:building|kitchen|area|restaurant))\b|\bleave the (?:building|kitchen|area|restaurant)\b|\bsaqu\w+ a todos\b|\bsalgan (?:todos|ahora|ya)\b|\bevacu\w+ (?:el|la|a|todos|ahora|ya)\b/;
const CONDITION = /\b(?:if|in case|when|whenever|unless|once|should|si|en caso|cuando)\b/;
const ordersOut = (sentence: string) => {
  const words = plain(sentence);
  return ORDERS_OUT.test(words) && !CONDITION.test(words);
};

/** A line that introduces the next one: a heading, or one ending in a colon. */
const INTRODUCES = /^\s*#{1,6}\s|[:\uff1a][*_\s]*$|^\s*(?:[-*+]|\d+[.)])\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
/** A line whose list says what not to do: "Do not:", "Until they arrive, don't
 *  touch any of these:", "No hagan nada de esto:". Every word of its last clause
 *  has to be known, because "No problem, do these:" and "Don't forget to:" ask
 *  for what comes next. */
const FORBIDS = new RegExp(
  "(?:^[^\\p{L}]*(?:(?:here'?s|here is|this is|important|some) )*(?:(?:things?|what) (?:not to do|to avoid)|(?:(?:lo|cosas) )?que no (?:deben? |hay que )?hacer)|" +
    "(?:^|[.,;:!?]|\\b(?:and|y)\\b)[^\\p{L}.,;:!?]*(?:(?:please|also|important|you|everyone|staff|people|por favor|tambien) )*(?:" +
    "(?:do not|don'?t|(?:should|must) not|never|avoid)(?: (?:do|doing|touch\\w*|us(?:e|ing)|go(?:ing)?|(?:re-?)?enter\\w*|return\\w*|open\\w*|unplug\\w*|try\\w*|attempt\\w*|turn\\w*|switch\\w*|flip\\w*|reset\\w*|mov(?:e|ing)|pour\\w*|put\\w*|throw\\w*|operat\\w*|restart\\w*|handl\\w*))?|" +
    "eviten?|(?:no|nunca)(?:(?=[^\\p{L}]*$)| (?:se |l[oa]s? |le )?(?:us(?:en|es|ar)|(?:hag|hac|deb|to(?:c|qu)|apagu?|vuelv|volv|entr|regres|abr|mue?v|ech|intent|acer(?:c|qu)|desconect|desenchuf|prend|enci?end|revis)(?:[ae][ns]?|[aei]r))(?:l[oa]s?|se|te|le)?)))" +
    "(?: (?:do|any|anything|of|these|this|those|the|following|things?|it|them|back|in|inside|into|to|for|on|near|yourself|yourselves|now|yet|ever|again|building|kitchen|equipment|unit|fire|area|while you wait|hacer|nada|de|esto|estas?|lo|siguiente|cosas|a|al|la|el|entrar|cocina|equipo|para|ahora|mientras|esperan?))*[^\\p{L}]*$",
  "u",
);
/** Brackets that don't change what the line asks for: "(even if it looks fine)". */
const ASIDES = /\((?![^()]*\b(?:do|instead|but|only|just|except|unless|haz|hagan?|solo|pero|sino)\b)[^()]*\)/g;
/** Where a sentence ends: at a line break, or at a full stop with a space after it. */
const SENTENCE_END = /\n|[.!?\u2026]+[*_"'\u2019\u201d)\]]*(?=\s)/g;
/** A sentence longer than this is read in parts. */
const LONGEST = 1_500;

/**
 * Checks a reply one sentence at a time, before it is shown or saved, while the
 * chat is about smoke or fire. In other chats every piece passes straight
 * through, until the reply itself tells people to get out.
 *
 * `said` is what the person wrote in this chat, oldest first. Pieces can be cut
 * anywhere: `push` returns the text that may be shown now, and `end` what was
 * still waiting. `end` can come after every step, and more text can follow.
 */
export function createFireGuard(said: readonly string[], { silent = false }: { silent?: boolean } = {}) {
  let topic = topicOf(said);
  let isSpanish = count(said.slice(-RECENT).join(" "), SPANISH) > count(said.slice(-RECENT).join(" "), ENGLISH);
  let warned = false;
  /** In the rest of a paragraph or list after a cut, where an order can go on:
   *  "Find the one marked FRYER. A quarter turn does it." */
  let wary = false;
  /** The sentence being written. */
  let unread = "";
  /** What was shown of it before the guard came on. */
  let passed = "";
  /** What introduced the list we are in, such as "Do not:". */
  let intro = "";
  /** The line before this one, when it ended without a full stop. */
  let before = "";
  let shown = "";
  /** Our words were the last thing shown. */
  let gap = false;

  const show = (text: string) => {
    if (gap && !text.trim()) return "";
    const next = gap ? `\n\n${text.replace(/^\s+/, "")}` : text;
    gap = false;
    shown += next;
    return next;
  };

  const replace = (sentence: string) => {
    wary = true;
    if (warned || silent) return "";
    warned = true;
    isSpanish ||= count(sentence, SPANISH) > count(sentence, ENGLISH) + 1;
    const words = INSTEAD[isSpanish ? "es" : "en"][topic === "cooking" ? "cooking" : "now"];
    const bold = (shown.slice(shown.lastIndexOf("\n\n") + 1).split("**").length - 1) % 2 === 1 ? "**" : "";
    const ours = show(`${bold}${shown.trim() ? "\n\n" : ""}${words}`);
    gap = true;
    return ours;
  };

  const read = (piece: string): string => {
    if (topic === null) return show(piece);
    const sentence = passed + piece;
    passed = "";
    const line = sentence.replace(/^\n+/, "");
    if (!line.trim()) return show(piece);
    const inList = LIST_ITEM.test(line);
    const item = line.replace(LIST_ITEM, "");
    if (/^\s*\n\s*\n/.test(sentence) && !inList) wary = false;
    const asksSomethingElse = topic === "other" && /\?\W*$/.test(item);
    if (wary && !asksSomethingElse && !helpsPeople(plain(item))) {
      before = "";
      return "";
    }
    const level = wary && topic === "maybe" ? "now" : topic;
    if (!inList) intro = "";
    const isForbidden = FORBIDS.test(plain(intro).replace(ASIDES, " "));
    const alone = isForbidden ? `${intro.replace(/[:\uff1a]/g, " ")} ${item}` : item;
    // "No te detengas" starts over, whatever the line before it says.
    const startsOver = isForbidden || /^\W*(?:do not|don'?t|never|nobody|no|nunca|nadie)\b/.test(plain(item));
    const joined = before && !startsOver ? `${before} ${item}` : alone;
    const beforeIsNot = before !== "" && /\b(?:do not|don'?t|never|not|no|nunca)\W*$/i.test(plain(before));
    const sends = beforeIsNot ? sendsSomeone(joined, level) : sendsSomeone(alone, level) || (joined !== alone && sendsSomeone(joined, level));
    if (INTRODUCES.test(line.split("\n").at(-1) ?? "")) intro = line;
    before = sends || /[.!?\u2026:][*_"'\u2019\u201d)\]\s]*$/.test(line) ? "" : item.trim();
    // Oil that smokes has its own answer, until the reply sends everyone out.
    if (topic === "cooking" && ordersOut(sentence)) topic = "maybe";
    return sends ? replace(sentence) : show(piece);
  };

  /** Reads every finished sentence in `unread`. */
  const readFinished = (): string => {
    let ready = "";
    SENTENCE_END.lastIndex = 0;
    for (let end = SENTENCE_END.exec(unread); end; end = SENTENCE_END.exec(unread)) {
      const at = end[0] === "\n" ? end.index : end.index + end[0].length;
      const sentence = unread.slice(0, at);
      const lastLine = sentence.slice(sentence.lastIndexOf("\n") + 1);
      if (!sentence.trim() || /^\s*(?:(?:[-*+]|\d+[.)])\s*|\d+[.)])$/.test(lastLine)) continue;
      ready += read(sentence);
      unread = unread.slice(at);
      SENTENCE_END.lastIndex = 0;
    }
    if (unread.length > LONGEST) {
      const at = unread.lastIndexOf(" ");
      ready += read(unread.slice(0, at + 1));
      unread = unread.slice(at + 1);
    }
    return ready;
  };

  /** Text of a chat that isn't about smoke or fire: shown at once, and watched. */
  const watch = (delta: string): string => {
    let ready = "";
    for (const word of delta.split(/(?<=[\s.!?])/)) {
      if (topic !== null) {
        unread += word;
        continue;
      }
      ready += show(word);
      passed = (/[.!?]\s+$|\n$/.test(passed) ? "" : passed) + word;
      if (passed.length > LONGEST) passed = passed.slice(-LONGEST / 2);
      if (ordersOut(passed)) topic = "maybe";
    }
    return ready + (topic === null ? "" : readFinished());
  };

  return {
    push(delta: string): string {
      if (topic === null) return watch(delta);
      unread += delta;
      return readFinished();
    },
    end(): string {
      const rest = unread;
      unread = "";
      const text = rest ? read(rest) : "";
      // What comes after a tool call is a new start, such as the companies it found.
      wary = false;
      return text;
    },
  };
}

/** Whether a whole text, such as a question form, may be shown as it is. */
export function passesFireGuard(said: readonly string[], text: string): boolean {
  const guard = createFireGuard(said);
  return guard.push(text) + guard.end() === text;
}
