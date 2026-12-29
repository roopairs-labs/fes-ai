import type { BlockAnswer } from "../../connectedApps/answerBlock";
import { aroundBlock, endOf } from "./blockAnswer";

/* What an app sent, as lists of rows. Apps put their list anywhere in the
   answer, so every list in it is found, under the path that leads to it. The
   same list on several pages of one answer ("pages[].orders") is one list. */

/** The text parts of an app's answer, all of them. */
export type AppAnswer = {
  texts: string[];
  /** Parts that aren't text (a picture, a file), which nobody here can read. */
  unreadable: number;
  /** For an app that puts its record in a marked block: what came of reading it. */
  block?: BlockAnswer;
};

export type AnswerList = {
  path: string;
  rows: unknown[];
  /** Whether it is one list in the answer, or was put together from pages of
   *  one, or from the lists that several rows have of their own. */
  from: "one" | "pages" | "rows";
  /** The app cut this list short: how many rows it left out, or null when it
   *  doesn't say. */
  missing?: number | null;
};

export type ReadShape = {
  /** The answer's JSON, or undefined when it isn't any. */
  json: unknown;
  /** Text the app sent beside its JSON. */
  said: string[];
  /** Part of it starts like JSON and isn't, so the app may have cut it off. */
  broken: boolean;
  /** The likeliest one first: the outermost list with the most rows. */
  lists: AnswerList[];
};

/** The path of a list that is the whole answer. */
export const WHOLE_ANSWER = "(top)";
const MAX_DEPTH = 8;
const MAX_LISTS = 40;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const LOOKS_LIKE_JSON = /^\s*(?:\{\s*["}]|\[\s*[[{"\]])/;

function parse(text: string): { json: unknown } | null {
  if (!LOOKS_LIKE_JSON.test(text)) return null;
  try {
    return { json: JSON.parse(text) };
  } catch {
    // One JSON object on each line is a list too.
  }
  const lines = text.split("\n").filter((line) => line.trim());
  if (lines.length < 2) return null;
  try {
    return { json: lines.map((line): unknown => JSON.parse(line)) };
  } catch {
    return null;
  }
}

const ID_FIELDS = ["id", "Id", "ID", "_id", "uuid", "gid"];

/** What a row calls itself. A whole number too big for JSON was rounded, so two
 *  different rows could seem to share it. */
export function idOf(row: unknown): string | null {
  if (!isRecord(row)) return null;
  for (const field of ID_FIELDS) {
    const id = Object.hasOwn(row, field) ? row[field] : undefined;
    if ((typeof id === "string" && id) || Number.isSafeInteger(id)) return `${typeof id}:${String(id)}`;
  }
  return null;
}

function collectLists(json: unknown, onPages: boolean, inBlock = false): AnswerList[] {
  const found = new Map<string, AnswerList>();
  const visit = (value: unknown, path: string, depth: number, from: AnswerList["from"]) => {
    if (depth > MAX_DEPTH) return;
    if (Array.isArray(value)) {
      const known = found.get(path);
      if (!known && found.size >= MAX_LISTS) return;
      const list = known ?? { path: path || WHOLE_ANSWER, rows: [], from };
      if (!known) found.set(path, list);
      if (from === "rows") list.from = from;
      const end = inBlock ? endOf(value) : null;
      if (end) list.missing = end.missing === null || list.missing === null ? null : (list.missing ?? 0) + end.missing;
      for (const row of end && !end.isRow ? value.slice(0, -1) : value) {
        list.rows.push(row);
        // Cells of a table aren't lists of their own. A page has no id, a row does.
        if (isRecord(row)) visit(row, `${path}[]`, depth + 1, from === "rows" || idOf(row) !== null ? "rows" : "pages");
      }
      return;
    }
    if (!isRecord(value)) return;
    for (const [key, inner] of Object.entries(value)) {
      if (typeof inner === "object" && inner !== null) visit(inner, path ? `${path}.${key}` : key, depth + 1, from);
    }
  };
  visit(json, "", 0, onPages ? "pages" : "one");
  const outermost = ({ path }: AnswerList) => (path.includes("[]") ? 1 : 0);
  const plain = ({ rows }: AnswerList) => (typeof rows[0] === "object" ? 0 : 1);
  return [...found.values()].sort(
    (a, b) => outermost(a) - outermost(b) || plain(a) - plain(b) || b.rows.length - a.rows.length,
  );
}

/** Some servers send one text part per row or page, so parts that are all JSON
 *  read as one list. */
export function readShape({ texts, block }: AppAnswer): ReadShape {
  if (block) {
    if (!block.ok) return { json: undefined, said: texts, broken: false, lists: [] };
    const { json, said } = aroundBlock(block);
    return { json, said, broken: false, lists: collectLists(json, false, true) };
  }
  const parts = texts.map((text) => ({ text, parsed: parse(text) }));
  const parsed = parts.flatMap((part) => (part.parsed ? [part.parsed.json] : []));
  const said = parts.flatMap(({ text, parsed: json }) => (json || !text.trim() ? [] : [text]));
  const broken = said.some((text) => LOOKS_LIKE_JSON.test(text));
  if (parsed.length === 0) return { json: undefined, said, broken, lists: [] };
  const onPages = parsed.length > 1 && parsed.every(Array.isArray);
  const json = parsed.length === 1 ? parsed[0] : onPages ? parsed.flat() : parsed;
  return { json, said, broken, lists: collectLists(json, onPages) };
}

/** A field of a row by its path, such as "total.amount", or "2" for the third
 *  cell of a row that is a plain list. Only what the app sent can be reached. */
export function fieldOf(row: unknown, path: string): unknown {
  if (typeof row !== "object" || row === null) return path === "value" ? row : undefined;
  if (Object.hasOwn(row, path) && !(Array.isArray(row) && path === "length")) {
    return (row as Record<string, unknown>)[path];
  }
  for (let dot = path.indexOf("."); dot > 0; dot = path.indexOf(".", dot + 1)) {
    const head = fieldOf(row, path.slice(0, dot));
    if (typeof head !== "object" || head === null) continue;
    const inner = fieldOf(head, path.slice(dot + 1));
    if (inner !== undefined) return inner;
  }
  return undefined;
}

const SAMPLE_ROWS = 50;
const MAX_FIELDS = 40;

/** The names of the fields in a list, from its first rows. */
export function fieldNames(rows: readonly unknown[]): string[] {
  const names = new Set<string>();
  const visit = (value: unknown, path: string, depth: number) => {
    if (isRecord(value) && depth < 3) {
      for (const [key, inner] of Object.entries(value)) visit(inner, path ? `${path}.${key}` : key, depth + 1);
    } else if (path) names.add(path);
  };
  for (const row of rows.slice(0, SAMPLE_ROWS)) {
    if (Array.isArray(row)) row.forEach((_, index) => names.add(String(index)));
    else if (isRecord(row)) visit(row, "", 0);
    else names.add("value");
  }
  return [...names].slice(0, MAX_FIELDS);
}
