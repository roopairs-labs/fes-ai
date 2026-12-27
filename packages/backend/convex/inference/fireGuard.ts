import { ordersOut, reportsFire, sendsSomeone, speaksOfFire, speaksOfSmokingOil } from "./fireTalk";

/* No reply about smoke or fire may send someone to a breaker, a panel, a plug
   or a switch, or back inside, whatever the model writes. The rules in
   prompts.ts say so too, but a small model broke them on the live site. */

const SPANISH = /[\u00bf\u00a1\u00f1]|\b(?:el|la|los|las|de|del|que|hay|en|un|una|mi|y|no|al|se|esta|está|sale|salgan|llame|llamen|humo|fuego|incendio|llamas)\b/giu;
const ENGLISH = /\b(?:the|is|are|a|an|of|to|and|from|my|in|on|it|you|your|there|call|get|out|smoke|fire|do|what)\b/gi;
const count = (text: string, words: RegExp) => text.match(words)?.length ?? 0;
const isSpanish = (text: string) => count(text, SPANISH) > count(text, ENGLISH);

const REPLY = {
  en: [
    "**Get everyone out now, then call 911 from outside.**",
    "- Stay out until the fire department says it's safe. Don't go back in for anything, the breaker included.\n- Don't touch the equipment, and never put water on it.\n- If someone is still inside, tell the 911 operator where they are.",
    "Once the fire department clears it, leave the equipment off until a qualified technician has checked it. I can help you find a Service Company then.",
  ].join("\n\n"),
  es: [
    "**Saquen a todos ahora y llamen al 911 desde afuera.**",
    "- Quédense afuera hasta que los bomberos digan que es seguro. No vuelvan a entrar por nada, ni siquiera por el breaker.\n- No toquen el equipo y nunca le echen agua.\n- Si alguien sigue adentro, díganle al operador del 911 dónde está.",
    "Cuando los bomberos den permiso, dejen el equipo apagado hasta que lo revise un técnico calificado. Después puedo ayudarles a encontrar una Service Company.",
  ].join("\n\n"),
};

const CLOSING = {
  en: "If there is smoke or fire, get everyone out and call 911. Stay out until the fire department says it's safe, and don't go back in for anything, the breaker included. Leave the equipment alone until a qualified technician has checked it.",
  es: "Si hay humo o fuego, saquen a todos y llamen al 911. Quédense afuera hasta que los bomberos digan que es seguro y no vuelvan a entrar por nada, ni siquiera por el breaker. No toquen el equipo hasta que lo revise un técnico calificado.",
};

/** Our own words for someone who clearly reports smoke or fire, or null. No
 *  model is asked then, so there is nothing for it to get wrong. */
export function fireReply(message: string): string | null {
  if (!reportsFire(message)) return null;
  return REPLY[isSpanish(message) ? "es" : "en"];
}

/** A line that introduces the next one: a heading, or one ending in a colon. */
const INTRODUCES = /^\s*#{1,6}\s|[:：][*_\s]*$|^\s*(?:[-*+]|\d+[.)])\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
/** Where a sentence ends: at a line break, or at a full stop with a space after it. */
const SENTENCE_END = /\n|[.!?\u2026]+[*_"'\u2019\u201d)\]]*(?=\s)/g;
/** Sentences held back after one that would be wrong if people had to get out. */
const HOLD = 3;

/**
 * Checks a reply one sentence at a time, before it is shown or saved.
 *
 * It is on when anything in `said` speaks of smoke, fire or sparks, or once the
 * reply itself tells people to get out. The first sentence that sends someone
 * to the power, the equipment or back in then ends the reply with our words.
 * Otherwise it only replaces a sentence that sends someone there because of
 * smoke or fire.
 *
 * `said` is what the person wrote in this chat, oldest first. Pieces can be cut
 * anywhere: each call returns the text that may be shown now, and `end` what
 * was still waiting.
 */
export function createFireGuard(said: readonly string[]) {
  const alarming = said.filter(speaksOfFire);
  const hotOil = alarming.length > 0 && alarming.every(speaksOfSmokingOil);
  let on = alarming.length > 0;
  let closed = false;
  /** The sentence being written, and sentences waiting to be cleared. */
  let unread = "";
  let held: string[] = [];
  /** What introduced the list we are in, such as "Do not:". */
  let intro = "";
  let shown = "";
  let warned = false;

  const show = (text: string) => {
    shown += text;
    return text;
  };
  const close = (sentence: string) => {
    closed = on;
    if (warned) return "";
    warned = true;
    const bold = (shown.slice(shown.lastIndexOf("\n\n") + 1).split("**").length - 1) % 2 === 1 ? "**" : "";
    const words = CLOSING[isSpanish(sentence) ? "es" : "en"];
    return show(`${bold}${shown.trim() ? "\n\n" : ""}${words}${on ? "" : "\n\n"}`);
  };

  const read = (sentence: string): string => {
    if (closed) return "";
    const inList = LIST_ITEM.test(sentence.replace(/^\n+/, ""));
    const whole = inList && intro ? `${intro} ${sentence}` : sentence;
    if (!inList) intro = "";
    if (INTRODUCES.test(sentence.split("\n").at(-1) ?? "")) intro = sentence;

    const sends = sendsSomeone(whole, { hotOil });
    if (ordersOut(sentence)) on = true;
    if (on && (sends || held.length > 0)) {
      held = [];
      return close(sentence);
    }
    if (sends && speaksOfFire(sentence)) return release() + close(sentence);
    if (!on && (sends || held.length > 0)) {
      held.push(sentence);
      return held.length > HOLD ? release() : "";
    }
    return show(sentence);
  };
  const release = () => {
    const text = held.join("");
    held = [];
    return show(text);
  };

  /** Reads every finished sentence in `unread`. */
  const readFinished = (): string => {
    let ready = "";
    SENTENCE_END.lastIndex = 0;
    for (let end = SENTENCE_END.exec(unread); end; end = SENTENCE_END.exec(unread)) {
      const at = end[0] === "\n" ? end.index : end.index + end[0].length;
      const sentence = unread.slice(0, at);
      const lastLine = sentence.slice(sentence.lastIndexOf("\n") + 1);
      if (!sentence.trim() || INTRODUCES.test(lastLine) || /^\s*\d+[.)]$/.test(lastLine)) continue;
      ready += read(sentence);
      unread = unread.slice(at);
      SENTENCE_END.lastIndex = 0;
    }
    return ready;
  };

  return {
    push(delta: string): string {
      if (closed) return "";
      unread += delta;
      return readFinished();
    },
    end(): string {
      const rest = unread;
      unread = "";
      return (rest ? read(rest) : "") + (closed ? "" : release());
    },
  };
}
