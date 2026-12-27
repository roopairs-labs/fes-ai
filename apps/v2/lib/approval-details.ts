/* The exact call on an approval card, for the person who decides: JSON, with
   who it reaches first, long text closed after a few lines, and codes for
   characters without a shape of their own. */

/** The end of a long text, and how many characters it has. */
export type ClosedText = { rest: string; count: number };

export type ApprovalDetails = {
  parts: (string | ClosedText)[];
  /** The first code in there, if any. */
  code: string | null;
};

const LONG_TEXT = 320;
/** What is shown of a long text: up to 240 characters, and whole words. */
const FIRST_LINES = /^[^]{160,240}(?=\s)|^[^]{240}/u;

/** Words in the name of a field that says who or what a call reaches. */
const WHO =
  /^(to|b?cc|address(es)?|(recipient|email|phone|channel|participant|attendee|invitee|guest|member|user|contact|assignee|destination|ur[il]|link|endpoint|webhook)s?)$/;
/** Words in the name of a field that holds text. */
const TEXT = /^(body|html|markdown|summary|(text|content|message|description|note|comment|subject|title|caption|template|instruction|prompt)s?)$/;

/** An emoji with everything it's made with, or one character to write as a code:
 *  one without a shape of its own, an accent after the fifth on a letter, or a
 *  blank other than a plain space after two in a row. JSON already writes a code
 *  for the control characters below U+0020. */
const EMOJI_OR_CODE =
  /(\p{ExtPict}\p{EMod}?\uFE0F?(?:\u200D\p{ExtPict}\p{EMod}?\uFE0F?)*|[\d#*]\uFE0F\u20E3)|[\p{DI}\p{Cf}\p{Zl}\p{Zp}\x7F-\x9F\uFFFC\u{1D159}]|(?<=\p{M}{5})\p{M}|(?<=[\p{Zs}\u2800]{2})(?! )[\p{Zs}\u2800]/gu;

export function approvalDetails(raw: string | undefined): ApprovalDetails | null {
  if (!raw || raw === "{}") return null;
  let code: string | null = null;
  const withCodes = (text: string) =>
    text.replace(EMOJI_OR_CODE, (found, emoji?: string) => {
      if (emoji) return found;
      const hex = found.codePointAt(0)!.toString(16).padStart(4, "0");
      const written = hex.length > 4 ? `\\u{${hex}}` : `\\u${hex}`;
      code ??= written;
      return written;
    });
  const parts = write(parsed(raw), "\n").map((part) =>
    typeof part === "string" ? withCodes(part) : { ...part, rest: withCodes(part.rest) },
  );
  return { parts, code };
}

function parsed(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** `JSON.stringify(value, null, 2)` in parts, in the order a person reads.
 *  Who it reaches is always written whole. */
function write(value: unknown, newline: string, whole = false): (string | ClosedText)[] {
  if (typeof value === "string") return whole ? [JSON.stringify(value)] : writeText(value);
  if (value === null || typeof value !== "object") return [String(value)];
  const inner = `${newline}  `;
  const [open, close] = Array.isArray(value) ? "[]" : "{}";
  const lines = Array.isArray(value)
    ? value.map((item) => write(item, inner, whole))
    : inReadingOrder(value).map(([name, item]) => [
        `${JSON.stringify(name)}: `,
        ...write(item, inner, says(name) === "who" || (whole && says(name) !== "text")),
      ]);
  if (lines.length === 0) return [`${open}${close}`];
  return [open!, ...lines.flatMap((line, at) => [at > 0 ? `,${inner}` : inner, ...line]), `${newline}${close}`];
}

function writeText(text: string): (string | ClosedText)[] {
  const shown = text.length > LONG_TEXT ? FIRST_LINES.exec(text)?.[0] : undefined;
  if (shown === undefined) return [JSON.stringify(text)];
  const rest = text.slice(shown.length);
  return [
    JSON.stringify(shown).slice(0, -1),
    { rest: JSON.stringify(rest).slice(1, -1), count: [...rest].length },
    '"',
  ];
}

/** Who it reaches, then what fits on a few lines, then lists, groups and long text. */
function inReadingOrder(fields: object): [string, unknown][] {
  const place = ([name, value]: [string, unknown]) => {
    if (says(name) === "who") return 0;
    return (typeof value === "object" && value !== null) || String(value).length > LONG_TEXT ? 2 : 1;
  };
  return Object.entries(fields).sort((a, b) => place(a) - place(b));
}

/** What a field's name says about it. The last word that says anything decides:
 *  `email_body` is text, and `message_to` is who it reaches. */
function says(name: string): "who" | "text" | undefined {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/);
  const word = words.findLast((word) => WHO.test(word) || TEXT.test(word));
  if (!word) return undefined;
  return WHO.test(word) ? "who" : "text";
}
