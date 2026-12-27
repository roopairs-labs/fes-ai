const EM_DASH = "\u2014";
const CLOSING_PUNCTUATION = /[\s).,;:!?\]}]/;
/** The quote, list and indent marks a line can start with. */
const LINE_MARKS = /^(?:\s|>|[-*+]\s|\d+[.)]\s)*/;
/** After a space, an opening bracket, or bold or italics that just opened. */
const NO_SPACE_BEFORE = /(?:^|[\s([])[*_~]*$/;
/** Inside `[label](here` or `<https://here`, where a space would end the link. */
const LINK_ADDRESS = /\]\(<?[^)\s]*$|<https?:\/\/[^>\s]*$/;
/** What follows those marks when a line opens or closes a code block. */
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})(.*)$/;

/**
 * Swaps the em dashes in one streaming reply for spaced hyphens. The prompt
 * already forbids them (prompts.ts); this covers the times a model forgets.
 * A hyphen and not a comma, because it never changes what a sentence says:
 * "8 AM - 5 PM" is still a range.
 *
 * The swap must never change how the reply renders. Code is left alone, a
 * link's address gets the encoded form of the same character, and a dash that
 * starts a line is escaped so it can't become a list or a heading. After a
 * bare address the dash is read as punctuation, because
 * "https://acme.test\u2014they" can't be told apart from a longer address.
 *
 * Call it once per reply and pass every piece of text through the function it
 * returns. Pieces can be cut anywhere, and each comes back at once: nothing
 * is dropped or held back.
 */
export function createPlainDashes(): (delta: string) => string {
  /** The current line as shown so far. */
  let line = "";
  /** Backticks in a row right now, and how many opened the inline code we are in. */
  let ticks = 0;
  let inlineCode = 0;
  /** The marker that opened the code block we are in, and how far in it sat. */
  let fence = "";
  let fenceIndent = 0;
  /** Bold, italics and strikethrough open on this line, as far as it was read. */
  const openMarks = new Set<string>();
  let marksRead = 0;
  let afterDash = false;

  const endLine = () => {
    // Inline code ends with its line, so a stray backtick can't switch this off for good.
    inlineCode = 0;
    openMarks.clear();
    marksRead = 0;
    const indent = marksLength(line);
    const [, marker = "", rest = ""] = FENCE.exec(line.slice(indent).trimEnd()) ?? [];
    if (!fence) {
      fence = marker;
      fenceIndent = indent;
    } else if (marker.startsWith(fence) && !rest && indent <= fenceIndent + 3) {
      fence = "";
    }
  };

  /** Whether this character closes bold, italics or strikethrough. */
  const closesMark = (char: string): boolean => {
    if (!"*_~".includes(char)) return false;
    const unread = line.slice(Math.max(marksRead, marksLength(line)));
    for (const [mark] of unread.matchAll(/\*{1,2}|_{1,2}|~{1,2}/g)) {
      if (!openMarks.delete(mark)) openMarks.add(mark);
    }
    marksRead = line.length;
    return [...openMarks].some((mark) => mark.startsWith(char));
  };

  const convert = (char: string): string => {
    if (char === "`") ticks += 1;
    else if (ticks > 0) {
      if (inlineCode === 0) inlineCode = ticks;
      else if (ticks === inlineCode) inlineCode = 0;
      ticks = 0;
    }
    if (char === "\n") endLine();

    if (char === EM_DASH && !fence && inlineCode === 0) {
      if (LINK_ADDRESS.test(line)) return encodeURIComponent(EM_DASH);
      const startsLine = marksLength(line) === line.length;
      const spaced = afterDash || NO_SPACE_BEFORE.test(line);
      afterDash = true;
      if (startsLine) return "\\-";
      return spaced ? "-" : " -";
    }
    const needsSpace = afterDash && !CLOSING_PUNCTUATION.test(char) && !closesMark(char);
    afterDash = false;
    return needsSpace ? ` ${char}` : char;
  };

  return (delta) => {
    let shown = "";
    for (const char of delta) {
      const piece = convert(char);
      shown += piece;
      line = char === "\n" ? "" : line + piece;
    }
    return shown;
  };
}

function marksLength(line: string): number {
  return LINE_MARKS.exec(line)?.[0].length ?? 0;
}
