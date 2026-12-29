import { type Completeness, completenessOf } from "./completeness";
import { BROKEN_NOTE, completenessNote, type Doubt, doubtNotes, NOT_A_LIST, type Oddities, oddityNotes } from "./notes";
import {
  addUp,
  asText,
  type Condition,
  countBy,
  distinctRows,
  hasMixedCurrencies,
  matchingRows,
  QueryError,
  requireField,
  sortRows,
} from "./query";
import { type AnswerList, type AppAnswer, fieldNames, fieldOf, type ReadShape, readShape } from "./shape";
import { fitRows, pageOfText, ROWS_HERE } from "./view";

export const WORK = ["count", "sum", "rows", "text"] as const;

/** What the model asks for. Its optional values can come as null. */
export type AnswerQuery = {
  work: (typeof WORK)[number];
  list?: string | null;
  where?: Condition[] | null;
  field?: string | null;
  groupBy?: string | null;
  uniqueBy?: string | null;
  sortBy?: string | null;
  descending?: boolean | null;
  fields?: string[] | null;
  limit?: number | null;
  start?: number | null;
  headerRow?: boolean | null;
};

type Kept = { answer: AppAnswer; request?: string; partly: boolean; approved: boolean };
/** `data` is the app's, `notes` are ours. */
export type KeptResult = { data: string; notes: string[] };

function judge({ json, broken }: ReadShape, list: AnswerList, { answer, request, partly }: Omit<Kept, "approved">): Completeness {
  if (list.missing === null) return { state: "partial" };
  if (list.missing !== undefined) return { state: "partial", total: list.rows.length + list.missing };
  return completenessOf({
    json,
    path: list.path,
    rows: list.rows.length,
    distinctRows: distinctRows(list).rows.length,
    request,
    missingParts: partly || answer.unreadable > 0 || broken,
  });
}

/** The list to warn about: one that is partial, or else the main one when it
 *  may be. All the pages in an answer can still be part of what the app has. */
export function doubtAbout(shape: ReadShape, kept: Omit<Kept, "approved">): Doubt | undefined {
  const judged = shape.lists.map((list, index) => ({
    index,
    sent: distinctRows(list).rows.length,
    completeness: judge(shape, list, kept),
  }));
  return (
    judged.find(({ completeness }) => completeness.state === "partial") ??
    judged.slice(0, 1).find(({ completeness }) => completeness.state === "maybe")
  );
}

/** Room for the words around the rows on a page. */
const AROUND_ROWS = 600;

function findList(lists: AnswerList[], path: string | null | undefined): AnswerList {
  const found = path ? lists.find((list) => list.path === path) : lists[0];
  if (found) return found;
  throw new QueryError(
    lists.length > 0
      ? `There is no list "${path}". The lists are: ${lists.map((list) => list.path).join(", ")}.`
      : 'This answer has no list to count or add up. Read it with "text".',
  );
}

/** A table whose first row names its columns, as rows with those names. */
function namedColumns(rows: unknown[]): unknown[] {
  const [first, ...rest] = rows;
  if (!Array.isArray(first)) throw new QueryError("These rows have named fields already, so leave out headerRow.");
  const seen = new Map<string, number>();
  const names = first.map((cell, index) => {
    const name = asText(cell ?? "").trim() || String(index);
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    return times === 1 ? name : `${name} (${times})`;
  });
  return rest.map((row) =>
    Array.isArray(row) ? Object.fromEntries(row.map((cell, index) => [names[index] ?? String(index), cell as unknown])) : row,
  );
}

const startOf = ({ start }: AnswerQuery) => Math.max(0, Math.floor(start ?? 0) || 0);

function readText({ answer }: Kept, whole: string, start: number, room: number): KeptResult {
  const { page, next } = pageOfText(whole, start, room);
  const left = answer.unreadable > 0 ? ["The app also sent something that isn't text, which FES AI can't read."] : [];
  return {
    data: page || "(nothing here)",
    notes: [
      next === null
        ? `That is the end of it (${whole.length} characters).`
        : `Characters ${start} to ${next} of ${whole.length}. Go on with start ${next}.`,
      ...left,
    ],
  };
}

/** Works out one question on a kept answer. Throws QueryError when the question
 *  doesn't fit the answer. */
export function readKept(kept: Kept, query: AnswerQuery, room: number): KeptResult {
  const { work, field, groupBy } = query;
  if (!WORK.includes(work)) throw new QueryError(`\`work\` must be one of: ${WORK.join(", ")}.`);
  const shape = readShape(kept.answer);
  if (work === "text" && !field) {
    const result = readText(kept, kept.answer.texts.join("\n"), startOf(query), room);
    if (shape.broken) result.notes.push(BROKEN_NOTE);
    else if (shape.lists.length === 0) result.notes.push(NOT_A_LIST);
    else {
      result.notes.push('Don\'t count or add up from this text. Use "count" or "sum".');
      result.notes.push(...doubtNotes(doubtAbout(shape, kept), kept.approved));
    }
    return result;
  }

  const list = findList(shape.lists, query.list);
  const { rows: distinct, copies, sameId } = distinctRows(list);
  const all = query.headerRow ? namedColumns(distinct) : distinct;
  const { rows, unclear } = matchingRows(all, {
    where: query.where ?? [],
    uniqueBy: query.uniqueBy ?? undefined,
  });

  if (work === "text") {
    requireField(all, field!);
    if (rows.length === 0) throw new QueryError("No row fits.");
    const result = readText(kept, asText(fieldOf(rows[0], field!) ?? ""), startOf(query), room);
    if (rows.length > 1) result.notes.push(`${rows.length} rows fit. This is the first one's.`);
    return result;
  }

  const completeness = judge(shape, list, kept);
  const result = (worked: Record<string, unknown>, odd: Omit<Oddities, "copies" | "sameId"> = {}): KeptResult => {
    const left = unclear > 0 || (odd.notAmounts ?? 0) > 0;
    const complete = left || completeness.state === "partial" ? false : completeness.state === "whole" || "unknown";
    return {
      data: JSON.stringify({ list: list.path, complete, rowsFromApp: all.length, matching: rows.length, ...worked }),
      notes: [
        completenessNote(completeness, distinct.length, kept.approved),
        ...oddityNotes({ copies, sameId, unclear, ...odd }),
      ],
    };
  };
  /** The same, with one page of `items` in it. */
  const paged = (
    { name, items, of, ...worked }: { name: string; items: unknown[]; of: string } & Record<string, unknown>,
    odd?: Parameters<typeof result>[1],
  ): KeptResult => {
    const start = startOf(query);
    const asked = items.slice(start, query.limit && query.limit > 0 ? start + Math.floor(query.limit) : undefined);
    const page = asked.length > 0 ? fitRows(asked, room - AROUND_ROWS) : { json: "[]", shown: 0, shortened: false };
    const next = start + page.shown;
    const more = next < items.length;
    const { data, notes } = result({ ...worked, from: start, next: more ? next : null, [name]: ROWS_HERE }, odd);
    return {
      data: data.replace(JSON.stringify(ROWS_HERE), () => page.json),
      notes: [
        more
          ? `This page shows ${page.shown} of the ${items.length} ${of}. Go on with start ${next}, or say in the reply that you show only some of them.`
          : `There are no ${of} after these.`,
        ...(page.shortened ? ['Long texts are cut short here. "text" with that field reads one in full.'] : []),
        ...notes,
      ],
    };
  };
  if (groupBy) requireField(all, groupBy);

  if (work === "count") {
    if (!groupBy) return result({ count: rows.length });
    return paged({ name: "counts", items: countBy(rows, groupBy), of: "groups", count: rows.length });
  }

  if (work === "sum") {
    if (!field) throw new QueryError(`Say which \`field\` to add up. The fields are: ${fieldNames(all).join(", ")}.`);
    requireField(all, field);
    const { totals, empty, notAmounts } = addUp(rows, field, groupBy ?? undefined);
    const currencies = new Set(totals.map(({ currency }) => currency));
    return paged(
      { name: "totals", items: totals, of: "totals", field },
      { empty, notAmounts, ...(currencies.size > 1 ? { mixedCurrencies: "added" as const } : {}) },
    );
  }

  const { sortBy, fields } = query;
  for (const name of [...(sortBy ? [sortBy] : []), ...(fields ?? [])]) requireField(all, name);
  const ordered = sortBy ? sortRows(rows, sortBy, query.descending ?? false) : rows;
  const items = fields?.length
    ? ordered.map((row) => Object.fromEntries(fields.map((name) => [name, fieldOf(row, name)])))
    : ordered;
  const mixed = sortBy && hasMixedCurrencies(rows, sortBy);
  return paged({ name: "rows", items, of: "rows that fit" }, mixed ? { mixedCurrencies: "compared" } : {});
}
