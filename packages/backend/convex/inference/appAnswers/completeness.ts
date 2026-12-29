import { isRecord, WHOLE_ANSWER } from "./shape";

/* Whether a list is all there is. An app that sends one page of a list says so
   in one of a few usual ways: a flag, the way to the next page, or a count
   higher than the rows it sent. */

/** - whole: nothing says there are more rows.
 *  - maybe: it has as many rows as apps send at a time, or as the call asked
 *    for, or the app says something about paging that we can't read.
 *  - partial: there are rows we don't have. */
export type Completeness = { state: "whole" } | { state: "maybe" } | { state: "partial"; total?: number };

const words = (text: string) => new Set(text.split(" "));

/* The words apps use, without case, dashes or underscores. Nobody can list them
   all, so a word that only looks like one of them still makes a list doubtful
   (LOOKS_LIKE_PAGING). */

/** True means that there is more, false that there isn't. */
const MORE = /^(?:has|is|are|results?)?(?:more|next|additional)(?:pages?|items|results|records|rows|data|entries|available|resultsavailable|exists?)?$/;
/** True means that something is missing, false says nothing. */
const CUT = /^(?:has|is|results?|list|data)*(?:prev|previous|previouspage|prevpage|truncated|partial|incomplete|incompleteresults|limited|clipped|capped|limitreached|limitexceeded)$/;
/** True means that this is the end, false that it isn't. */
const LAST = /^(?:is)?(?:last|lastpage|lastbatch|finalpage|endoflist|endofresults|endofdata|eof|exhausted)(?:reached)?$/;
/** The same, but a task has a "done" of its own too. */
const LOOSE_LAST = words("done complete completed finished");
/** Leads to another page. */
const WAY_ON = /^(?:odata)?(?:next|prev|previous)(?:page|cursor|token|url|link|uri|href|offset|marker|key|start$|skip|from|batch|records|results)/;
/** Google's way back to a list that has been read to its end. */
const NOT_A_WAY_ON = /synctoken/;
/** The same, but only beside other words about paging. */
const LOOSE_WAY_ON = words("next previous prev");
/** The place where this page ends. Some apps give it on the last page too. */
const PLACE = /cursor|pagetoken|paginationtoken|pagingtoken|continuation|resumptiontoken|evaluatedkey|scrollid|searchafter|bookmark/;
const LOOSE_PLACE = words("after continue");
/** The place where this page starts, or the one it was asked for. */
const NOT_A_PLACE = /^(?:start|current|self|before|first|request)/;
const TOTAL =
  /^total(?:count|results?|records|items|rows|size|hits|elements|matches|entries|number|found)$|^(?:numfound|recordstotal|recordsfiltered|countall)$/;
const LOOSE_TOTAL = words("total");
/** Often only the rows on this page, so it can't show that they are all. */
const COUNT = words("count found matches matched resultcount recordcount rowcount itemcount hits");
const LEFT = /^(?:remaining|left)(?:items?|rows|records|results|pages?)?(?:count)?$/;
const PAGES = words("totalpages totalpage pagecount numpages lastpage pages");
const PAGE = words("page currentpage pagenumber pageindex");
const ROWS_BEFORE = words("offset skip startat startindex");
/** In a request. "after" is as often a date. */
const FROM_A_PLACE = words("cursor pagetoken nextpagetoken nextcursor startcursor startingafter after");
const PAGING = words("paging pagination pageinfo page pager meta metadata responsemetadata links cursor cursors");
const PAGE_SIZE = words("limit perpage pagesize maxresults maxitems top");
const LOOKS_LIKE_PAGING = /page|paging|pagina|cursor|token|next|more|remain|truncat|continu|partial|incomplete/;

/** Row counts at which apps usually stop. */
const USUAL_PAGE_SIZES = new Set([10, 20, 25, 30, 40, 50, 60, 100, 150, 200, 250, 300, 400, 500, 1000, 2000, 2500, 5000, 10_000]);

const plain = (key: string) => key.toLowerCase().replace(/[^a-z]/g, "");
const isOn = (value: unknown) => value === true || value === "true";
const isOff = (value: unknown) => value === false || value === "false";
const isFlag = (value: unknown) => isOn(value) || isOff(value);
const isEmpty = (value: unknown) => value === null || value === "" || value === 0 || isOff(value);

const wholeNumber = (value: unknown): number | null => {
  const number = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : null;
};

type Signs = {
  /** The app says that there is more, or that this is the end. */
  more: boolean;
  done: boolean;
  /** Where the page ends, which can also be the end of the list. */
  place: boolean;
  /** Something about paging that we don't know the meaning of. */
  unclear: boolean;
  totals: number[];
  /** These only count when they are higher than the rows there are. */
  counts: number[];
  /** The most rows the app says it sends at once. */
  sizes: number[];
};
/** Where the words stand: `inRow` is inside a row of some other list. `list` is
 *  the list's own name, as in "total_orders". */
type Place = { list: string; inRow: boolean; inPaging: boolean; depth: number };

function readSigns(holder: Record<string, unknown>, signs: Signs, place: Place) {
  const { list, inRow, inPaging, depth } = place;
  const keys = Object.keys(holder).map(plain);
  const paged = inPaging || keys.some((key) => PAGE_SIZE.has(key) || PAGE.has(key) || ROWS_BEFORE.has(key));
  const one = list.replace(/s$/, "");
  const aboutList = new Set([`total${list}`, `${list}total`, `${list}count`, `${one}count`, `num${list}`, `count${list}`]);
  for (const [name, value] of Object.entries(holder)) {
    const key = plain(name);
    if (Array.isArray(value) || value === undefined || !key) continue;
    const isWay = WAY_ON.test(key) || (LOOSE_WAY_ON.has(key) && (depth === 0 || inPaging));
    if (isRecord(value) && !isWay) {
      if (LOOSE_TOTAL.has(key) && wholeNumber(value.value) !== null) signs.totals.push(wholeNumber(value.value)!);
      else if (PAGING.has(key) && depth < 2) readSigns(value, signs, { ...place, inPaging: true, depth: depth + 1 });
      continue;
    }
    const number = wholeNumber(value);
    if (NOT_A_WAY_ON.test(key)) signs.done ||= !isEmpty(value);
    else if ((isFlag(value) || number !== null) && MORE.test(key)) {
      if (isEmpty(value)) signs.done = true;
      else signs.more = true;
    } else if (isFlag(value) && CUT.test(key)) signs.more ||= isOn(value);
    else if (isFlag(value) && (LAST.test(key) || (LOOSE_LAST.has(key) && !inRow))) {
      if (isOff(value)) signs.more = true;
      else signs.done = true;
    } else if (isWay) {
      if (!isEmpty(value)) signs.more = true;
      else if (key.includes("next")) signs.done = true;
    } else if (key === "offset" && typeof value === "string" && value.trim() && number === null) {
      // Some apps hand back the next page's place under this name.
      signs.more = true;
    } else if (NOT_A_PLACE.test(key) && PLACE.test(key)) continue;
    else if (PLACE.test(key) || (LOOSE_PLACE.has(key) && inPaging)) signs.place ||= !isEmpty(value);
    else if (ROWS_BEFORE.has(key)) signs.more ||= (number ?? 0) > (key === "startindex" ? 1 : 0);
    else if (PAGES.has(key) || (paged && PAGE.has(key))) signs.more ||= (number ?? 0) > 1;
    else if (PAGE_SIZE.has(key)) signs.sizes.push(...(number === null ? [] : [number]));
    else if (LEFT.test(key) && number !== null) signs.more ||= number > 0;
    else if (number !== null && (TOTAL.test(key) || (LOOSE_TOTAL.has(key) && paged))) signs.totals.push(number);
    else if (number !== null && ((COUNT.has(key) && (paged || depth === 0)) || aboutList.has(key))) signs.counts.push(number);
    else if (LOOKS_LIKE_PAGING.test(key) && !PAGE.has(key) && !inRow && !isEmpty(value)) signs.unclear = true;
  }
}

/** What the call itself asked for: a later page, or no more than so many rows. */
function readRequest(json: string | undefined): { laterPage: boolean; numbers: Set<number> } {
  const numbers = new Set<number>();
  let laterPage = false;
  const visit = (value: unknown, key: string, depth: number) => {
    if (isRecord(value)) {
      if (depth < 3) for (const [name, inner] of Object.entries(value)) visit(inner, plain(name), depth + 1);
      return;
    }
    const number = typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value)) ? Number(value) : null;
    if (number !== null) numbers.add(number);
    if (["page", "pagenumber"].includes(key) && number !== null && number > 1) laterPage = true;
    if (ROWS_BEFORE.has(key) && number !== null && number > (key === "startindex" ? 1 : 0)) laterPage = true;
    if (typeof value === "string" && value && FROM_A_PLACE.has(key) && !/^\d{4}-\d\d/.test(value)) laterPage = true;
  };
  try {
    visit(json ? JSON.parse(json) : null, "", 0);
  } catch {
    // Arguments that aren't JSON never reach an app.
  }
  return { laterPage, numbers };
}

/** Everything on the way to a list can say something about it. */
function signsAbout(json: unknown, path: string): Signs {
  const signs: Signs = { more: false, done: false, place: false, unclear: false, totals: [], counts: [], sizes: [] };
  const list = plain(path.split(/\.|\[\]/).at(-1) ?? "");
  const visit = (value: unknown, rest: string, inRow = false) => {
    if (rest.startsWith("[]")) {
      if (Array.isArray(value)) for (const row of value) visit(row, rest.slice(2).replace(/^\./, ""), true);
      return;
    }
    if (!isRecord(value)) return;
    readSigns(value, signs, { list, inRow, inPaging: false, depth: 0 });
    // A key can have a dot in it, so the path is matched against the keys.
    for (const [key, inner] of Object.entries(value)) {
      if (rest.startsWith(`${key}.`)) visit(inner, rest.slice(key.length + 1), inRow);
      else if (rest.startsWith(`${key}[]`)) visit(inner, rest.slice(key.length), inRow);
    }
  };
  visit(json, path === WHOLE_ANSWER ? "" : path);
  return signs;
}

export function completenessOf({
  json,
  path,
  rows,
  distinctRows = rows,
  request,
  missingParts,
}: {
  json: unknown;
  path: string;
  /** How many rows the app sent, and how many without repeats. */
  rows: number;
  distinctRows?: number;
  /** The call's arguments, as JSON. */
  request?: string;
  /** Part of the answer couldn't be read, or part of the work failed. */
  missingParts?: boolean;
}): Completeness {
  const { more, done, place, unclear, totals, counts, sizes } = signsAbout(json, path);
  const { laterPage, numbers } = readRequest(request);
  const onPages = path.includes("[]");
  // Each page repeats the same total. Different ones are about other things.
  const total = new Set(totals).size === 1 ? totals[0] : undefined;
  const most = Math.max(...(onPages ? [] : [...totals, ...counts]), total ?? 0);
  if (most > distinctRows) return { state: "partial", total: most };
  if (missingParts) return { state: "partial" };
  // Pages up to the last one each say there is a next.
  if (onPages && total === distinctRows) return { state: "whole" };
  if (more || laterPage) return { state: "partial" };
  if (total === distinctRows) return { state: "whole" };
  // One page's end says nothing about the others.
  if (place && (!done || onPages)) return { state: "partial" };
  if (done) return { state: "whole" };
  const full = USUAL_PAGE_SIZES.has(rows) || (rows > 0 && (numbers.has(rows) || sizes.some((size) => size <= rows)));
  return full || unclear ? { state: "maybe" } : { state: "whole" };
}
