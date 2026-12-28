// Code (fenced blocks and inline spans) and the addresses of links must never
// be rewritten, so we split on them and only transform the prose in between.
const FIXED_REGION = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\([a-z][a-z\d+.-]*:(?:\\[^]|[^\\)\s])*)/gi;

// Existing $$...$$ math is protected the same way while we look at single-$.
const DOLLAR_MATH_REGION = /(\$\$[^$]*?\$\$)/g;

/* A backslash that has one before it is a character of the text. */
const PAREN_MATH = /(?<!\\)\\\(((?:[^\\]|\\[^)])+?)\\\)/g;
const BRACKET_MATH = /(?<!\\)\\\[((?:[^\\]|\\[^\]])+?)\\\]/g;

/**
 * Whether the inside of `\[…\]` is words. The editor used to save
 * "[see note 2]" that way (components/editor/document-text.ts), and those
 * documents are still there. It puts a backslash before a `_` or `*` in the
 * text, so only one without it counts as a formula's.
 */
function isBracketedText(tex: string): boolean {
  return !/\\[a-zA-Z]|[=^_+*<>{}|]/.test(tex.replace(/\\[^a-zA-Z]/g, ""));
}

/* A dollar sign with a digit after it starts a price, so it ends no formula. One
   with a backslash before it is a character of the text. */
const SINGLE_DOLLAR = /(?<!\\)\$([^$\n]+?)(?<!\\)\$(?!\d)/g;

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
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(SINGLE_DOLLAR, (match, tex: string) =>
            looksLikeMath(tex) ? `$$${tex}$$` : match,
          ),
    )
    .join("");
}

/**
 * Models slip out of the $$...$$ delimiters they're told to use — into
 * \(...\)/\[...\] (not parsed at all) or single-dollar pairs like
 * "$3 + 5 = 8$" (kept as plain text so prices stay prices). Rewrite the
 * slips that are unambiguously math to $$...$$ outside of code, so they
 * still typeset — inline and inside table cells alike.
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
    .split(FIXED_REGION)
    .map((part, i) => {
      // Odd indices are the captured regions; leave them untouched.
      if (i % 2 === 1) return part;
      return convertSingleDollars(
        part
          .replace(PAREN_MATH, (_, tex: string) => `$$${tex}$$`)
          .replace(BRACKET_MATH, (match, tex: string) => (isBracketedText(tex) ? match : `$$${tex}$$`)),
      );
    })
    .join("");
}
