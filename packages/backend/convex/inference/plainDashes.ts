const EM_DASH = "\u2014";
const EMPTY_OR_SPACED = /(^|\s)$/;
const CLOSING_PUNCTUATION = /[\s).,;:!?\]}]/;

/**
 * Swaps the em dashes in one streaming reply for spaced hyphens. The prompt
 * already forbids them (prompts.ts); this covers the times a model forgets.
 * A hyphen and not a comma, because it never changes what a sentence says:
 * "8 AM - 5 PM" is still a range. Code is left alone.
 *
 * Call it once per reply and pass every piece of text through the function it
 * returns. Pieces can be cut anywhere, and each comes back at once: nothing
 * is dropped or held back.
 */
export function createPlainDashes(): (delta: string) => string {
  /** The current line as shown so far. */
  let line = "";
  /** Backticks in a row right now, and how many opened the code we are in. */
  let ticks = 0;
  let code = 0;
  let afterDash = false;

  const convert = (char: string): string => {
    if (char === "`") ticks += 1;
    else if (ticks > 0) {
      if (code === 0) code = ticks;
      else if (code >= 3 ? ticks >= code : ticks === code) code = 0;
      ticks = 0;
    }
    // Inline code ends with its line, so a stray backtick can't switch this off for good.
    if (char === "\n" && code < 3) code = 0;

    if (char === EM_DASH && code === 0) {
      const spaced = afterDash || EMPTY_OR_SPACED.test(line);
      afterDash = true;
      return spaced ? "-" : " -";
    }
    const needsSpace = afterDash && !CLOSING_PUNCTUATION.test(char) && !(char === "*" && isBoldOpen(line));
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

function isBoldOpen(line: string): boolean {
  return line.split("**").length % 2 === 0;
}
