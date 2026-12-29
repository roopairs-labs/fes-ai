import { type AnswerList, isRecord, WHOLE_ANSWER } from "./shape";

/* What fits in front of the model. Whole rows go in, with long texts cut short
   before any row is left out: five emails should be five emails. */

const TEXT_LIMITS = [2000, 500, 200, 60];
/** Where the rows go, in the JSON around them. No app writes this. */
export const ROWS_HERE = "\u0000rows";

const cutAt = (text: string, end: number) =>
  // Never through the middle of an emoji.
  text.slice(0, /[\uD800-\uDBFF]/.test(text[end - 1] ?? "") ? end - 1 : end);

function stringify(value: unknown, maxText: number): { json: string; shortened: boolean } {
  let shortened = false;
  const json = JSON.stringify(value, (_key, inner: unknown) => {
    if (typeof inner !== "string" || inner.length <= maxText) return inner;
    shortened = true;
    return `${cutAt(inner, maxText)}… (${inner.length} characters in all)`;
  });
  return { json, shortened };
}

export type FittedRows = {
  /** JSON, one row after the other. */
  json: string;
  shown: number;
  /** Long texts in these rows were cut short. */
  shortened: boolean;
};

/** As many rows from the start as fit, and at least one. */
export function fitRows(rows: readonly unknown[], room: number): FittedRows {
  let best: FittedRows = { json: "[]", shown: 0, shortened: false };
  for (const maxText of TEXT_LIMITS) {
    const parts: string[] = [];
    let length = 2;
    let shortened = false;
    for (const row of rows) {
      const part = stringify(row, maxText);
      if (length + part.json.length + 1 > room) break;
      parts.push(part.json);
      length += part.json.length + 1;
      shortened ||= part.shortened;
    }
    if (parts.length > best.shown) best = { json: `[${parts.join(",")}]`, shown: parts.length, shortened };
    if (best.shown === rows.length) return best;
  }
  if (best.shown > 0) return best;
  const { json } = stringify(rows[0], TEXT_LIMITS.at(-1)!);
  return { json: JSON.stringify([`${cutAt(json, Math.floor(room / 2))}…`]), shown: 1, shortened: true };
}

function withList(json: unknown, path: string, rows: unknown): unknown {
  if (path === WHOLE_ANSWER) return rows;
  if (!isRecord(json)) return json;
  return Object.fromEntries(
    Object.entries(json).map(([key, inner]) => {
      if (key === path) return [key, rows];
      return [key, path.startsWith(`${key}.`) ? withList(inner, path.slice(key.length + 1), rows) : inner];
    }),
  );
}

/** The answer made to fit: everything with its long texts cut short, or else
 *  the first rows of its main list. Null when neither shows much of it. */
export function firstLook(json: unknown, list: AnswerList, said: readonly string[], room: number): string | null {
  const before = said.length > 0 ? `${cutAt(said.join("\n"), Math.floor(room / 4))}\n` : "";
  const left = room - before.length;
  for (const maxText of TEXT_LIMITS.slice(0, 3)) {
    const { json: text } = stringify(json, maxText);
    if (text.length <= left) return before + text;
  }
  const around = stringify(withList(json, list.path, ROWS_HERE), 200).json;
  if (list.path.includes("[]") || around.length > left / 2) return null;
  const { json: rows } = fitRows(list.rows, left - around.length);
  return before + around.replace(JSON.stringify(ROWS_HERE), () => rows);
}

export const pageOfText = (text: string, start: number, room: number) => {
  const page = cutAt(text.slice(start), room);
  const next = start + page.length;
  return { page, next: next < text.length ? next : null };
};
