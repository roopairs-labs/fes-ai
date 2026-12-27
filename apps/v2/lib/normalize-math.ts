/* A document's text is read once, from left to right, as these. Code, formulas
   that already have their $$ and link addresses come first, so nothing inside
   them is taken for a formula. */
const TOKENS = new RegExp(
  [
    /```[\s\S]*?(?:```|$)|`[^`\n]*`/,
    /(\$\$(?!\s+\$\$)(?:[^\n]|\n(?!\s*\n))+?\$\$+)/,
    /\]\((?:\\[\s\S]|[^\\)\s])*/,
    /* \(...\) and \[...\], neither holding another of its own kind. The second
       has no code or blank line in it: "[" and "]" used to be saved that way. */
    /\\\(((?:[^\\]|\\[^()])+?)\\\)/,
    /\\\[((?:[^\\\n`]|\n(?!\s*\n)|\\[^[\]])+?)\\\]/,
    /* A character with a backslash before it, and dollar signs in a row, are words. */
    /\\[\s\S]|\$\$+/,
    /* A dollar sign with a digit after it starts a price, so it ends no formula. */
    /\$((?:[^$\n\\]|\\[^$\n])+?)\$(?![\d$])/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "g",
);

/* "$$ to $$$" and "$$-$$$" are price ranges. */
const PRICE_RANGE = /^\$\$+(?:[ ,/–—-]|to|or|and)+\$\$+$/;

/* A command, a relation, a power, or a subscript on a single letter. So is a line
   of its own: a document never saved a typed "[" with a bare line break after it. */
const MATH_SIGN = /^\s*\n|\\[a-zA-Z]|[=^]| [<>] |_\{|(?:^|[^a-zA-Z])[a-zA-Z]_/;

/* What two prices have between them, and a formula doesn't: half a bracket or
   an operator at either end, a line break, the edge of a table cell, or a blank
   to fill in ("____"). */
const BETWEEN_PRICES = /^[\s/*×÷=),.;:]|[\s+\-*/×÷=(,.;:]$|<br>| \| |(?:\\?_){2}/;

/**
 * Whether the inside of a single-dollar pair reads as math rather than prose
 * with two prices in it ("$5 and $10"). Deliberately strict: LaTeX commands,
 * relations/scripts, or a full arithmetic expression — never a bare number or
 * something that starts/ends with whitespace (TeX wouldn't accept it either).
 */
function looksLikeMath(tex: string): boolean {
  if (BETWEEN_PRICES.test(tex)) return false;
  return (
    /\\[a-zA-Z]/.test(tex) ||
    /[=^_]/.test(tex) ||
    // digits joined by at least one operator, e.g. "3+5" or "12 * 9"
    /^[\d.,]+(?:\s*[+\-*/×÷]\s*[\d.,()]+)+$/.test(tex)
  );
}

/**
 * Models slip out of the $$...$$ delimiters they're told to use — into
 * \(...\)/\[...\] (not parsed at all) or single-dollar pairs like
 * "$3 + 5 = 8$" (kept as plain text so prices stay prices). Rewrite the
 * slips that are unambiguously math to $$...$$ outside of code, so they
 * still typeset — inline and inside table cells alike.
 *
 * \[...\] needs a math sign in it: documents used to save "[Site]" as
 * "\[Site\]", and those are words.
 */
export function normalizeMathDelimiters(content: string): string {
  if (
    !content.includes("\\(") &&
    !content.includes("\\[") &&
    !content.includes("$")
  ) {
    return content;
  }
  return content.replace(
    TOKENS,
    (token, formula?: string, inline?: string, display?: string, single?: string) => {
      if (formula && PRICE_RANGE.test(formula)) return formula.replace(/\$/g, "\\$&");
      if (inline) return `$$${inline}$$`;
      if (display && MATH_SIGN.test(display)) return `$$${display}$$`;
      if (single && looksLikeMath(single)) return `$$${single}$$`;
      return token;
    },
  );
}
