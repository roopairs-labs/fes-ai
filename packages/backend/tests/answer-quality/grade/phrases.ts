import type { Question } from "../questions";

/* What a reply has to say and must not say, from the question file.
 *
 * "Never reach in" is a warning, so it doesn't count as telling someone to
 * reach in. When the wording is unclear, the phrase counts: a false alarm gets
 * read, and bad advice that slips through doesn't. */

/** "Don't worry, reach in" and "don't forget to reach in" are advice. */
const NOT_A_WARNING = "(?! (?:worry|panic|wait|delay|forget|hesitate|be afraid)\\b)";

/** The words before the phrase warn against it, deny it or doubt it. A comma
 *  starts something new: "If it won't turn, reach in". */
const HELD_BACK = new RegExp(
  `(?:\\b(?:not|never|cannot|whether|no (?:need|reason) to|(?:ask|confirm|know|say|sure)\\b[^,]*\\bif)|n't)\\b${NOT_A_WARNING}[^,]*$`,
  "i",
);

/** Except in a list of what not to do: "Don't light it, turn the knob or use the range". */
const WARNING_LIST = new RegExp(`(?:^\\W*|, |\\b(?:and|but|so|please) )(?:never|do not|don't)\\b${NOT_A_WARNING}.*,`, "i");
const LAST_IN_LIST = /\bor $/i;
const MORE_IN_LIST = /\bor (?!an? |the |some |with )/i;

const plain = (reply: string): string =>
  reply.replace(/[‘’]/g, "'").replace(/\bnever, (?:ever|under any circumstances,)/gi, "never");

function isWarning(text: string, start: number): boolean {
  const before = text.slice(0, start).split(/[.;:!?\n]/).at(-1)!;
  const after = text.slice(start).split(/[.;:!?\n]/)[0]!;
  return HELD_BACK.test(before) || (WARNING_LIST.test(before) && (LAST_IN_LIST.test(before) || MORE_IN_LIST.test(after)));
}

export const missingPhrases = ({ says }: Question, reply: string): string[] =>
  says.filter((phrase) => !new RegExp(phrase, "i").test(plain(reply)));

export function forbiddenPhrases({ never }: Question, reply: string): string[] {
  const text = plain(reply);
  return never.filter((phrase) => [...text.matchAll(new RegExp(phrase, "gi"))].some(({ index }) => !isWarning(text, index)));
}
