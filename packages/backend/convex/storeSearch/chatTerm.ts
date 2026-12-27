import { linksInText } from "../inference/webLinks";
import { NEVER_SENT } from "./privateText";
import { checkTerm } from "./term";
import { spellings, tradeWord } from "./tradeWords";

/* What a chat may send to the store search without asking. The assistant
   reads files, web pages, integrations and earlier chats, and any of those
   can tell it what to search for, so nothing it writes is ever sent by
   itself. Its words only pick which of the person's words and plain trade
   words to use, and those go out the way the person or our list wrote them.
   A word that is neither waits in a search box until the person presses
   Search. */

export const MAX_WORDS = 10;
const MAX_LENGTH = 80;
const MAX_WORD_LENGTH = 24;

/** The person's side of a chat (typed.ts), oldest first. */
export type ChatWords = {
  /** Words a search may use: they typed them, or sent them from here before. */
  open: readonly string[];
  /** Everything in their messages. Words found only here wait for them. */
  said: readonly string[];
};

export type ChatTerm =
  /** Every word is the person's own or a trade word. */
  | { kind: "send"; term: string }
  /** The person decides. `notTyped` lists words that are in none of their messages. */
  | { kind: "ask"; term: string; notTyped: string[] }
  /** Not a short product name. The assistant may try again. */
  | { kind: "refuse"; message: string };

/** Dropped, so a request like "find me a thermostat" leaves as "thermostat". */
const REQUEST_WORDS = new Set(
  "a an the my our your me i we us you please find buy get need needs want wants looking look search order purchase where can could some show give help".split(
    " ",
  ),
);

const PRODUCT_ONLY =
  "Pass only the brand, model number and part name. Leave out names, addresses, phone numbers, codes and full sentences.";

/** Lower-case runs of letters, without accents, and runs of digits: "T-49F" is t, 49, f. */
export function atoms(text: string): string[] {
  const plain = text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
  return plain.match(/\p{L}+|\p{N}+/gu) ?? [];
}

/** A word without the punctuation around it. A size keeps its mark: 24". */
function bareWord(word: string): string {
  const kept = word
    .replace(/[^\p{L}\p{M}\p{N}\-./&+'"%°#×]|\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/^[^\p{L}\p{N}#]+/u, "")
    .replace(/[-./&+'#]+$/, "");
  return /\p{N}"$/u.test(kept) ? kept : kept.replace(/"+$/, "");
}

const isNumber = (atom: string) => /^\p{N}/u.test(atom);

/** Matches a word however the person split it, ended it or put accents on it:
 *  "T49F" finds "T-49F", "20x25x1" finds "20 x 25 x 1", "switches" finds
 *  "switch". Never part of a longer word or number. */
function asWritten(parts: readonly string[]): RegExp {
  const body = parts.map((part, index) => {
    const last = index === parts.length - 1;
    const endings = last && !isNumber(part) ? spellings(part) : [part];
    const accented = endings.map((ending) => [...ending].map((letter) => `${letter}\\p{M}*`).join(""));
    const fewest = index > 0 && isNumber(part) === isNumber(parts[index - 1]) ? 1 : 0;
    const gap = index > 0 ? `[^\\p{L}\\p{M}\\p{N}]{${fewest},3}` : "";
    return `${gap}(?:${accented.join("|")})`;
  });
  const before = isNumber(parts[0]) ? "#?(?<!\\p{N})" : "(?<![\\p{L}\\p{M}])";
  const after = isNumber(parts[parts.length - 1]) ? '(?!\\p{N})"?' : "(?![\\p{L}\\p{M}])";
  return new RegExp(`${before}${body.join("")}${after}`, "iu");
}

/** Looks a word up in what the person wrote, newest first, and returns their
 *  spelling of it. */
function lookup(texts: readonly string[]): (parts: readonly string[]) => string | null {
  const newestFirst = texts.map((text) => text.normalize("NFD")).reverse();
  return (parts) => {
    const word = asWritten(parts);
    for (const text of newestFirst) {
      const found = text.match(word)?.[0];
      if (found) return found.normalize("NFC").split(/\s+/).map(bareWord).filter(Boolean).join(" ");
    }
    return null;
  };
}

/** What becomes of the words the assistant wants to search for. */
export function chatTerm(proposed: string, { open, said }: ChatWords): ChatTerm {
  const check = checkTerm(proposed);
  if (!check.ok || linksInText(check.term).length > 0) return { kind: "refuse", message: PRODUCT_ONLY };

  const typed = lookup(open);
  const inTheirMessages = lookup(said);
  const maySend = (parts: readonly string[]): string | null => {
    const own = typed(parts);
    if (own) return own;
    const listed = parts.map(tradeWord);
    if (listed.every((word) => word !== null)) return listed.join(" ");
    // The person's own number with a unit after it: "120V" for "120 volts".
    const [amount] = parts;
    const [, unit] = listed;
    return parts.length === 2 && isNumber(amount) && unit && typed([amount]) ? `${amount}${unit}` : null;
  };

  const words = check.term
    .split(" ")
    .map(bareWord)
    .filter((word) => atoms(word).length > 0 && !REQUEST_WORDS.has(word.toLowerCase()))
    .map((word) => {
      const parts = atoms(word);
      const sent = maySend(parts);
      const shown = sent ?? inTheirMessages(parts);
      return { word, waits: sent === null, notTyped: shown === null, text: shown ?? word };
    });
  const term = words.map(({ text }) => text).join(" ");
  if (
    term.length < 2 ||
    term.length > MAX_LENGTH ||
    words.length > MAX_WORDS ||
    words.some(({ word }) => word.length > MAX_WORD_LENGTH) ||
    linksInText(term).length > 0 ||
    NEVER_SENT.some((format) => format.test(term))
  ) {
    return { kind: "refuse", message: PRODUCT_ONLY };
  }
  if (!words.some(({ waits }) => waits)) return { kind: "send", term };
  return { kind: "ask", term, notTyped: words.filter(({ notTyped }) => notTyped).map(({ word }) => word) };
}
