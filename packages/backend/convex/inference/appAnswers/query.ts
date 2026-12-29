import {
  addAmounts,
  type Amount,
  compareAmounts,
  formatAmount,
  readAmount,
  type ReadAmount,
  ZERO,
} from "./amounts";
import { type AnswerList, fieldNames, fieldOf, idOf, isRecord } from "./shape";

/* What the model may ask about a list, worked out here on every row. Field
   names, words and values are only ever compared. None of them is a pattern or
   code, wherever it came from. */

export const COMPARISONS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "more_than",
  "at_least",
  "less_than",
  "at_most",
  "empty",
  "not_empty",
] as const;
export type Comparison = (typeof COMPARISONS)[number];
export type Condition = { field: string; is: Comparison; value?: string | null };

export type RowsQuery = {
  where?: Condition[];
  /** Keep one row for each value of this field. */
  uniqueBy?: string;
};

/** The model can put this right by asking again. */
export class QueryError extends Error {}

const isMissing = (value: unknown) => value === undefined || value === null || value === "";
export const asText = (value: unknown): string => (typeof value === "string" ? value : (JSON.stringify(value) ?? ""));
const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/** Below, at or above the wanted value, or null when the two can't be compared. */
function order(value: unknown, wanted: string): number | null {
  if (DAY.test(wanted) || TIME.test(wanted)) {
    if (typeof value !== "string" || !(DAY.test(value) || TIME.test(value))) return null;
    // Against a day, the day as the app wrote it counts, whatever the hour.
    if (DAY.test(wanted) || DAY.test(value)) {
      const [day, wantedDay] = [value.slice(0, 10), wanted.slice(0, 10)];
      return day === wantedDay ? 0 : day > wantedDay ? 1 : -1;
    }
    const difference = Date.parse(value) - Date.parse(wanted);
    return Number.isNaN(difference) ? null : Math.sign(difference);
  }
  const [a, b] = [readAmount(value), readAmount(wanted)];
  if (!a || !b || (a.currency && b.currency && a.currency !== b.currency)) return null;
  return compareAmounts(a.amount, b.amount);
}

function isEqual(value: unknown, wanted: string): boolean {
  if (Array.isArray(value)) return value.some((item) => isEqual(item, wanted));
  const text = asText(value);
  if (sameWords(text, wanted)) return true;
  // "007" and "7" are two different numbers of something, 7 and 7.00 are one amount.
  if (typeof value === "string" && /^\d+$/.test(value) && /^\d+$/.test(wanted)) return false;
  return readAmount(value) !== null && order(value, wanted) === 0;
}

/** Whether a row fits, or null when nobody can tell. */
function fits(row: unknown, { field, is, value: given }: Condition): boolean | null {
  const value = fieldOf(row, field);
  const wanted = given ?? "";
  if (is === "empty") return isMissing(value);
  if (is === "not_empty") return !isMissing(value);
  if (is === "not_equals") return isMissing(value) || !isEqual(value, wanted);
  if (is === "not_contains") return isMissing(value) || !asText(value).toLowerCase().includes(wanted.toLowerCase());
  if (isMissing(value)) return false;
  if (is === "equals") return isEqual(value, wanted);
  if (is === "contains") return asText(value).toLowerCase().includes(wanted.toLowerCase());
  const difference = order(value, wanted);
  if (difference === null) return null;
  if (is === "more_than") return difference > 0;
  if (is === "at_least") return difference >= 0;
  return is === "less_than" ? difference < 0 : difference <= 0;
}

export function requireField(rows: readonly unknown[], field: string) {
  if (rows.some((row) => fieldOf(row, field) !== undefined)) return;
  throw new QueryError(`No row has a field "${field}". The fields are: ${fieldNames(rows).join(", ")}.`);
}

export type DistinctRows = {
  rows: unknown[];
  /** Rows left out: exact copies, id and all, of a row on another page. */
  copies: number;
  /** Rows that share an id with an earlier one and are still here. */
  sameId: number;
};

/** The list without the rows an app sent twice, as happens when a list changes
 *  between two pages. In one list, or in lists that belong to different rows, a
 *  repeat can be meant: the same part on two orders is paid for twice. */
export function distinctRows({ rows, from }: AnswerList): DistinctRows {
  if (from === "rows") return { rows, copies: 0, sameId: 0 };
  const seen = new Map<string, Set<string>>();
  let copies = 0;
  let sameId = 0;
  const distinct = rows.filter((row) => {
    const id = idOf(row);
    if (id === null) return true;
    const text = JSON.stringify(row);
    const known = seen.get(id);
    if (!known) {
      seen.set(id, new Set([text]));
      return true;
    }
    if (from === "pages" && known.has(text)) {
      copies += 1;
      return false;
    }
    known.add(text);
    sameId += 1;
    return true;
  });
  return { rows: distinct, copies, sameId };
}

export type Matches = {
  rows: unknown[];
  /** Rows left out because a condition couldn't be checked on them. */
  unclear: number;
};

function checkCondition(rows: readonly unknown[], { field, is, value }: Condition) {
  if (!COMPARISONS.includes(is)) throw new QueryError(`\`is\` must be one of: ${COMPARISONS.join(", ")}.`);
  requireField(rows, field);
  if (is === "empty" || is === "not_empty") return;
  if (!value?.trim()) throw new QueryError(`"${is}" needs a \`value\`. To find rows without one, use "empty".`);
  const inOrder = ["more_than", "at_least", "less_than", "at_most"].includes(is);
  if (inOrder && !readAmount(value) && !DAY.test(value) && !TIME.test(value)) {
    throw new QueryError(`"${is}" needs a number, or a date like 2026-01-31.`);
  }
}

export function matchingRows(rows: readonly unknown[], { where = [], uniqueBy }: RowsQuery): Matches {
  for (const condition of where) checkCondition(rows, condition);
  let unclear = 0;
  let matching = rows.filter((row) => {
    const answers = where.map((condition) => fits(row, condition));
    if (answers.includes(false)) return false;
    if (!answers.includes(null)) return true;
    unclear += 1;
    return false;
  });
  if (uniqueBy) {
    requireField(rows, uniqueBy);
    const seen = new Set<string>();
    matching = matching.filter((row) => {
      const value = fieldOf(row, uniqueBy);
      if (isMissing(value)) return true;
      const key = asText(value);
      return !seen.has(key) && Boolean(seen.add(key));
    });
  }
  return { rows: matching, unclear };
}

const NO_VALUE = "(none)";

const groupName = (row: unknown, field: string) => {
  const value = fieldOf(row, field);
  return isMissing(value) ? NO_VALUE : asText(value);
};

export type CountGroup = { group: string; count: number };

export function countBy(rows: readonly unknown[], field: string): CountGroup[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const group = groupName(row, field);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return [...counts].map(([group, count]) => ({ group, count })).sort((a, b) => b.count - a.count);
}

const CURRENCY_FIELDS = ["currency", "currency_code", "currencyCode", "CurrencyCode", "Currency", "iso_currency_code", "CurrencyIsoCode"];
export const NO_CURRENCY = "(no currency given)";

/** The currency a row gives for an amount: beside it, or further up the row. */
function currencyBeside(row: unknown, field: string): string | undefined {
  for (let holder = field; ; ) {
    const dot = holder.lastIndexOf(".");
    holder = dot < 0 ? "" : holder.slice(0, dot);
    for (const name of CURRENCY_FIELDS) {
      const value = fieldOf(row, holder ? `${holder}.${name}` : name);
      const code = isRecord(value) ? (value.code ?? value.value) : value;
      if (typeof code === "string" && code.trim()) return code.trim().toUpperCase();
    }
    if (!holder) return undefined;
  }
}

export type Total = { group?: string; currency?: string; sum: string; rows: number };
export type Totals = {
  totals: Total[];
  /** Rows with nothing in the field. */
  empty: number;
  /** Rows whose value isn't clearly an amount. They are in no total. */
  notAmounts: number;
};

/** The exact sum of a field: one for each currency, never one across them. */
export function addUp(rows: readonly unknown[], field: string, groupBy?: string): Totals {
  const sums = new Map<string, { group?: string; currency?: string; sum: Amount; rows: number }>();
  let empty = 0;
  let notAmounts = 0;
  let anyCurrency = false;
  for (const row of rows) {
    const value = fieldOf(row, field);
    if (isMissing(value)) {
      empty += 1;
      continue;
    }
    const read = readAmount(value);
    if (!read) {
      notAmounts += 1;
      continue;
    }
    const currency = currencyOf(row, field, read);
    anyCurrency ||= currency !== undefined;
    const group = groupBy === undefined ? undefined : groupName(row, groupBy);
    const key = JSON.stringify([group, currency]);
    const known = sums.get(key) ?? { group, currency, sum: ZERO, rows: 0 };
    sums.set(key, { ...known, sum: addAmounts(known.sum, read.amount), rows: known.rows + 1 });
  }
  const totals = [...sums.values()]
    .sort((a, b) => b.rows - a.rows)
    .map(({ group, currency, sum, rows: added }) => ({
      ...(group === undefined ? {} : { group }),
      ...(anyCurrency ? { currency: currency ?? NO_CURRENCY } : {}),
      sum: formatAmount(sum),
      rows: added,
    }));
  return { totals, empty, notAmounts };
}

/** "$" says less than a code beside it, which could be another dollar. */
const currencyOf = (row: unknown, field: string, read: ReadAmount) => currencyBeside(row, field) ?? read.currency;

/** In order of a field: amounts, then words and dates, and rows without it last. */
export function sortRows(rows: readonly unknown[], field: string, descending: boolean): unknown[] {
  const keyed = rows.map((row) => {
    const value = fieldOf(row, field);
    const amount = readAmount(value)?.amount;
    return { row, amount, text: isMissing(value) ? null : asText(value) };
  });
  const rank = ({ amount, text }: (typeof keyed)[number]) => (amount ? 0 : text === null ? 2 : 1);
  const turn = descending ? -1 : 1;
  return keyed
    .sort((a, b) => {
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (a.amount && b.amount) return turn * compareAmounts(a.amount, b.amount);
      if (a.text === null || b.text === null || a.text === b.text) return 0;
      return a.text > b.text ? turn : -turn;
    })
    .map(({ row }) => row);
}

/** Whether a field holds more than one currency, which nothing here converts. */
export function hasMixedCurrencies(rows: readonly unknown[], field: string): boolean {
  const currencies = new Set<string>();
  for (const row of rows) {
    const read = readAmount(fieldOf(row, field));
    if (read) currencies.add(currencyOf(row, field, read) ?? NO_CURRENCY);
    if (currencies.size > 1) return true;
  }
  return false;
}
