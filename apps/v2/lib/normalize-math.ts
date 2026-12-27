// Code regions (fenced blocks and inline spans) and link addresses must never
// be rewritten, so we split on them and only transform the prose in between.
const UNTOUCHED_REGION = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\((?:\\[\s\S]|[^\\)\s])*)/g;

// Existing $$...$$ math is protected the same way while we look at single-$.
const DOLLAR_MATH_REGION = /(\$\$[^$]*?\$\$)/g;
/* "$$ to $$$" and "$$-$$$" are price ranges. */
const PRICE_RANGE = /^\$\$(?:[ ,/–—-]|to|or|and)*\$\$$/;

/* \(...\) and \[...\], neither holding another of its own kind. A pair of
   backslashes is a typed one and goes first, so it never opens a formula. */
const LATEX_MATH = /\\\\|\\\(((?:[^\\]|\\[^()])+?)\\\)|\\\[((?:[^\\]|\\[^[\]])+?)\\\]/g;

/* A command, a relation, a power, or a subscript on a single letter. */
const MATH_SIGN = /\\[a-zA-Z]|[=^]|_\{|(?:^|[^a-zA-Z])[a-zA-Z]_/;
/* A dollar sign with a digit after it starts a price, so it ends no formula.
   One with a backslash before it is a typed one. */
const SINGLE_DOLLAR = /\\[\s\S]|\$((?:[^$\n\\]|\\[^$\n])+?)\$(?!\d)/g;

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

function convertSingleDollars(prose: string): string {
  return prose
    .split(DOLLAR_MATH_REGION)
    .map((part, i) => {
      if (i % 2 === 1) return PRICE_RANGE.test(part) ? part.replace(/\$/g, "\\$&") : part;
      return part.replace(SINGLE_DOLLAR, (match, tex?: string) =>
        tex !== undefined && looksLikeMath(tex) ? `$$${tex}$$` : match,
      );
    })
    .join("");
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
  return content
    .split(UNTOUCHED_REGION)
    .map((part, i) => {
      // Odd indices are the captured regions; leave them untouched.
      if (i % 2 === 1) return part;
      return convertSingleDollars(
        part.replace(LATEX_MATH, (match, inline?: string, display?: string) => {
          if (inline !== undefined) return `$$${inline}$$`;
          return display !== undefined && MATH_SIGN.test(display) ? `$$${display}$$` : match;
        }),
      );
    })
    .join("");
}
