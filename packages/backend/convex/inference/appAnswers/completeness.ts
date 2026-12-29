import { isRecord, WHOLE_ANSWER } from "./shape";

/* Whether a list is all there is. An app that sends one page of a list says so
   in one of a few usual ways: a flag, the way to the next page, or a count
   higher than the rows it sent. */

/** - whole: nothing says there are more rows.
 *  - maybe: it has exactly as many rows as apps send at a time, or as the call
 *    asked for, and the app doesn't say whether that's all.
 *  - partial: there are rows we don't have. */
export type Completeness = { state: "whole" } | { state: "maybe" } | { state: "partial"; total?: number };

const words = (text: string) => new Set(text.split(" "));

const MORE = words(
  "hasmore hasnext hasnextpage hasprevious haspreviouspage hasprev hasprevpage hasmoreitems hasmoreresults " +
    "hasadditionalresults moreresults moreavailable moreresultsavailable truncated istruncated resultstruncated " +
    "incompleteresults",
);
const LAST = words("islast islastpage lastpagereached");
/** The same, but a task has a "done" of its own too. */
const LOOSE_LAST = words("done last");
const WAY_ON = words(
  "nextcursor nextpagetoken nextpage nexttoken nexturl nextlink nextpageurl nextpagelink nextpageuri nextpagecursor " +
    "nextoffset nextmarker nextrecordsurl nextpageid continuationtoken odatanextlink prevcursor previouscursor " +
    "previouspagetoken previouspage prevpage previouspageurl prevpageurl",
);
const TOTAL = words(
  "totalcount totalresults totalrecords totalitems totalrows totalsize totalhits totalelements totalmatches " +
    "totalentries totalnumber numfound",
);
const PAGES = words("totalpages pagecount numpages");
/** Words that are about paging only beside others that are. */
const LOOSE_WAY_ON = words("next previous prev");
const LOOSE_TOTAL = words("total");
/** Often only the rows on this page, so it can't show that they are all. */
const COUNT = words("count");
const PAGE = words("page currentpage pagenumber");
const ROWS_BEFORE = words("offset skip startat startindex");
/** In a request. "after" is as often a date. */
const FROM_A_PLACE = words("cursor pagetoken nextpagetoken nextcursor startcursor startingafter after");
const PAGING = words("paging pagination pageinfo page pager meta metadata responsemetadata links cursor cursors");
const PAGE_SIZE = words("limit perpage pagesize maxresults page offset skip startat top");

/** Row counts at which apps usually stop. */
const USUAL_PAGE_SIZES = new Set([10, 20, 25, 30, 40, 50, 60, 100, 150, 200, 250, 300, 400, 500, 1000, 2000, 2500, 5000, 10_000]);

const plain = (key: string) => key.toLowerCase().replace(/[^a-z]/g, "");
const isWayOn = (value: unknown) =>
  (typeof value === "string" && value.trim() !== "") || (typeof value === "number" && value > 0) || isRecord(value);
const isOn = (value: unknown) => value === true || value === "true";
const isOff = (value: unknown) => value === false || value === "false";

const wholeNumber = (value: unknown): number | null => {
  const number = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : null;
};

type Signs = { more: boolean; done: boolean; totals: number[]; counts: number[] };
/** Where the words stand: `inRow` is inside a row of some other list. */
type Place = { inRow: boolean; inPaging: boolean; depth: number };

function readSigns(holder: Record<string, unknown>, signs: Signs, { inRow, inPaging, depth }: Place) {
  const keys = Object.keys(holder).map(plain);
  const paged = inPaging || keys.some((key) => PAGE_SIZE.has(key));
  for (const [name, value] of Object.entries(holder)) {
    const key = plain(name);
    if (Array.isArray(value)) continue;
    if (isRecord(value) && !WAY_ON.has(key) && !LOOSE_WAY_ON.has(key)) {
      if (PAGING.has(key) && depth < 2) readSigns(value, signs, { inRow, inPaging: true, depth: depth + 1 });
      continue;
    }
    if (MORE.has(key)) {
      if (isOn(value)) signs.more = true;
      else if (isOff(value) && !/prev|truncated/.test(key)) signs.done = true;
    } else if (LAST.has(key) || (LOOSE_LAST.has(key) && !inRow)) {
      if (isOff(value)) signs.more = true;
      else if (isOn(value)) signs.done = true;
    } else if (WAY_ON.has(key) || (LOOSE_WAY_ON.has(key) && (depth === 0 || inPaging))) {
      if (isWayOn(value)) signs.more = true;
      else if (key.startsWith("next") && (value === null || value === "")) signs.done = true;
    } else if (key === "offset" && typeof value === "string" && value.trim() && !/^\d+$/.test(value)) {
      // Some apps hand back the next page's place under this name.
      signs.more = true;
    } else if (ROWS_BEFORE.has(key)) {
      if (Number(value) > (key === "startindex" ? 1 : 0)) signs.more = true;
    } else if (PAGES.has(key) || (paged && (PAGE.has(key) || key === "pages"))) {
      if (Number(value) > 1) signs.more = true;
    } else {
      const number = wholeNumber(value);
      if (number === null) continue;
      if (TOTAL.has(key) || (LOOSE_TOTAL.has(key) && paged)) signs.totals.push(number);
      else if (COUNT.has(key) && (paged || depth === 0)) signs.counts.push(number);
    }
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
  const signs: Signs = { more: false, done: false, totals: [], counts: [] };
  const visit = (value: unknown, rest: string, inRow = false) => {
    if (rest.startsWith("[]")) {
      if (Array.isArray(value)) for (const row of value) visit(row, rest.slice(2).replace(/^\./, ""), true);
      return;
    }
    if (!isRecord(value)) return;
    readSigns(value, signs, { inRow, inPaging: false, depth: 0 });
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
  const { more, done, totals, counts } = signsAbout(json, path);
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
  if (done || total === distinctRows) return { state: "whole" };
  return USUAL_PAGE_SIZES.has(rows) || (rows > 0 && numbers.has(rows)) ? { state: "maybe" } : { state: "whole" };
}
