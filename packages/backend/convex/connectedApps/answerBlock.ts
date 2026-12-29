/* Some apps don't answer with JSON alone. Theirs has a line or two about the
   answer first, and then the record as JSON between two marker lines. The app's
   entry in FES_CONNECTED_APPS names the markers (config.ts). Nothing here sends
   a request. */

/** Two whole lines, compared letter for letter. */
export type AnswerBlock = {
  start: string;
  end: string;
  /** The app's tools that can answer without a block, by their exact names. */
  toolsWithout?: string[];
};

export type BlockAnswer =
  | {
      ok: true;
      /** The record or list in the block. */
      json: unknown;
      /** What stands before and after it, in the same text part. */
      before: string;
      after: string;
    }
  | { ok: false; why: "missing" | "not closed" | "not JSON" | "more than one" };

const MAX_MARKER_CHARS = 200;

/** The app's `answerBlock` setting, or null when it isn't two different lines. */
export function parseAnswerBlock(raw: unknown): AnswerBlock | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { start, end, toolsWithout } = raw as Record<string, unknown>;
  const isMarker = (value: unknown): value is string =>
    typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= MAX_MARKER_CHARS && !/[\r\n]/.test(value);
  if (!isMarker(start) || !isMarker(end) || start === end) return null;
  const isName = (value: unknown): value is string => typeof value === "string" && value.length > 0;
  if (Array.isArray(toolsWithout) && toolsWithout.every(isName)) return { start, end, toolsWithout };
  // Without the list, a missing block is still never taken for an answer.
  if (toolsWithout !== undefined) console.warn("[connected apps] an answerBlock's toolsWithout can't be read, so it is ignored");
  return { start, end };
}

/** What the block holds. Some apps put a Markdown code fence around the JSON,
 *  which has to close with the marks that opened it. */
function withoutFence(block: string): string {
  return /^(`{3,}|~{3,})[^`~\n]*\n([^]*)\n\1$/.exec(block.trim())?.[2] ?? block;
}

/** The one marked block in an answer's text parts. Anything but exactly one
 *  whole block of JSON can't be read, and then nothing may be taken from the
 *  answer. */
export function readAnswerBlock(texts: readonly string[], { start, end }: AnswerBlock): BlockAnswer {
  const parts = texts.map((text) => text.split("\n"));
  const at = (lines: string[], marker: string) =>
    lines.flatMap((line, index) => (line.trim() === marker ? [index] : []));
  const opened = parts.flatMap((lines) => at(lines, start).map((from) => ({ lines, from })));
  if (opened.length === 0) return { ok: false, why: "missing" };
  if (opened.length > 1) return { ok: false, why: "more than one" };
  const { lines, from } = opened[0]!;
  const ends = parts.flatMap((part) => at(part, end));
  const to = at(lines, end).find((index) => index > from);
  if (to === undefined) return { ok: false, why: "not closed" };
  if (ends.length > 1) return { ok: false, why: "more than one" };
  try {
    return {
      ok: true,
      json: JSON.parse(withoutFence(lines.slice(from + 1, to).join("\n"))),
      before: lines.slice(0, from).join("\n").trim(),
      after: lines.slice(to + 1).join("\n").trim(),
    };
  } catch {
    return { ok: false, why: "not JSON" };
  }
}
