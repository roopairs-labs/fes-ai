import { linksInText } from "../inference/webLinks";
import { checkTerm } from "./term";
import { TRADE_WORDS } from "./tradeWords";

/* What a chat may send to the store search without asking. The assistant
   reads files, web pages, integrations and earlier chats, and any of those
   can tell it what to search for, so its words are never trusted. A search
   goes out by itself only when every word was typed by the person in this
   chat or is a plain trade word. Anything else waits in a search box until
   the person presses Search. */

const MAX_WORDS = 10;
const MAX_LENGTH = 80;
const MAX_WORD_LENGTH = 24;

export type ChatTerm =
  /** Every word is the person's own or a trade word. */
  | { kind: "send"; term: string }
  /** Some words are the assistant's: the person decides. */
  | { kind: "ask"; term: string; notTyped: string[] }
  /** Not a short product name. The assistant may try again. */
  | { kind: "refuse"; message: string };

/** Dropped, so a request like "find me a thermostat" leaves as "thermostat". */
const REQUEST_WORDS = new Set(
  "a an the my our your me i we us you please find buy get need needs want wants looking look search order purchase where can could some show give help".split(
    " ",
  ),
);

/** Phone, social security, card and street address formats. */
const PRIVATE_FORMATS: readonly RegExp[] = [
  /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/,
  /(?:^|\D)\d{3}-\d{2}-\d{4}(?!\d)/,
  /\d{4}[\s-]\d{4}[\s-]\d{4}[\s-]\d{4}|\d{4}[\s-]\d{6}[\s-]\d{5}|\d{15,}/,
  /(?:^|\s)\d{1,6}\s+(?:\p{L}+\.?\s+){1,3}(?:street|st|avenue|ave|boulevard|blvd|road|rd|highway|hwy|parkway|pkwy|suite|ste)(?!\p{L})/iu,
];

const PRODUCT_ONLY =
  "Pass only the brand, model number and part name. Leave out names, addresses, phone numbers, codes and full sentences.";

/** Lower-case runs of letters and runs of digits: "T-49F" is t, 49, f. */
export function atoms(text: string): string[] {
  const plain = text
    .replace(/[™®©℠]/g, " ")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
  return plain.match(/\p{L}+|\p{N}+/gu) ?? [];
}

/** A word without the punctuation around it. A size keeps its mark: 24". */
function bareWord(word: string): string {
  const kept = word
    .replace(/[^\p{L}\p{M}\p{N}\-./&+'"%°#×]/gu, "")
    .replace(/^[^\p{L}\p{N}#]+/u, "")
    .replace(/[-./&+'#]+$/, "");
  return /\p{N}"$/u.test(kept) ? kept : kept.replace(/"+$/, "");
}

/** The word as it is, and with its plural ending added or removed. */
function spellings(word: string): string[] {
  return [
    word,
    `${word}s`,
    `${word}es`,
    ...(word.length > 3 ? [word.replace(/s$/, ""), word.replace(/es$/, ""), word.replace(/ies$/, "y")] : []),
  ];
}

const isTradeWord = (word: string) => spellings(word).some((spelling) => TRADE_WORDS.has(spelling));

/** Says whether the person typed a word, however it was split: "T49F" for
 *  "T-49F", "20x25x1" for "20 x 25 x 1", "switches" for "switch". */
function typedBy(messages: readonly string[]): (parts: string[]) => boolean {
  const typed = messages.map((message) => ` ${atoms(message).join(" ")} `).join("|");
  return (parts) => {
    const last = parts[parts.length - 1];
    const before = parts.slice(0, -1);
    return spellings(last).some((ending) => typed.includes(` ${[...before, ending].join(" ")} `));
  };
}

/** What becomes of the words the assistant wants to search for. `typed` holds
 *  the person's own messages in this chat. */
export function chatTerm(proposed: string, typed: readonly string[]): ChatTerm {
  const check = checkTerm(proposed);
  if (!check.ok || linksInText(check.term).length > 0) return { kind: "refuse", message: PRODUCT_ONLY };

  const words = check.term
    .split(" ")
    .map(bareWord)
    .filter((word) => atoms(word).length > 0 && !REQUEST_WORDS.has(word.toLowerCase()));
  const term = words.join(" ");
  if (
    term.length < 2 ||
    term.length > MAX_LENGTH ||
    words.length > MAX_WORDS ||
    words.some((word) => word.length > MAX_WORD_LENGTH) ||
    PRIVATE_FORMATS.some((format) => format.test(term))
  ) {
    return { kind: "refuse", message: PRODUCT_ONLY };
  }

  const wasTyped = typedBy(typed);
  const isKnown = (word: string) => {
    const parts = atoms(word);
    if (parts.every(isTradeWord) || wasTyped(parts)) return true;
    // The person's own number with a unit after it: "120V" for "120 volts".
    const [amount, unit] = parts;
    return parts.length === 2 && /^\p{N}+$/u.test(amount) && isTradeWord(unit) && wasTyped([amount]);
  };
  const notTyped = words.filter((word) => !isKnown(word));
  return notTyped.length === 0 ? { kind: "send", term } : { kind: "ask", term, notTyped };
}
