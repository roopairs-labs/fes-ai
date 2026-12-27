import type { FesInput } from "./input";
import { placeGap, placeState, stateName } from "./placeCheck";
import type { CompanyCard, FesResult, FesToolOutput } from "./schemas";

/* FES Directory answers a brand search with every company tied to the brand,
   however far away, the brand's own listings first. This keeps the ones worth
   calling from the place asked about, nearest first, and says what it left out. */

/** Past this, a company is too far for a service call. */
export const FAR_MILES = 100;

/** Reps cover whole regions, and dealers and parts suppliers ship. */
const ANY_DISTANCE = new Set(["reps", "sells", "parts"]);

/** Directory notes that count the list it sent: "19 of 19 results". */
const COUNTS_THE_LIST = /\d of /;

/** With a ZIP, a brand search shows the companies close by, or everyone when
 *  nobody is. A city gets no distances, so its own companies come first, then
 *  the rest of its state. */
export function nearestFirst(result: FesResult): FesResult {
  const { zip, place, state = "", relation = "", limit } = result.input as FesInput;
  if (result.tool !== "find_by_brand" || (!zip && !place)) return result;
  const found = result.output;
  const gap = (card: CompanyCard) =>
    zip ? (card.miles ?? Infinity) : placeGap(place ?? "", card.place ?? "");
  const sorted = [...found.results].sort((a, b) => gap(a) - gap(b));
  const close = zip && !ANY_DISTANCE.has(relation) ? sorted.filter((card) => isClose(card, place)) : sorted;
  const shown = close.length > 0 ? close : sorted;
  const results = shown.slice(0, limit);
  /* Each card still says its own coverage. */
  const theirs =
    results.length < sorted.length
      ? found.notes.filter((note) => !COUNTS_THE_LIST.test(note))
      : found.notes;
  const ours = zip ? distanceNotes(sorted, close) : [stateNote(state, found)];
  return {
    ...result,
    output: {
      ...found,
      results,
      notes: [...ours, ...theirs],
      hasMore: found.hasMore || results.length < shown.length,
    },
  };
}

/** A confirmed service area that reaches the ZIP is close, however far away the
 *  company is. No distance on file isn't, unless it's in the city asked about. */
function isClose({ miles, place, coverage }: CompanyCard, asked = ""): boolean {
  if (coverage?.state === "covered" || coverage?.state === "edge") return true;
  if (miles !== null) return miles <= FAR_MILES;
  return placeState(asked) !== undefined && placeGap(asked, place ?? "") === 0;
}

/** A company with no distance on file can still be the closest one, so it is
 *  named with its city instead of only counted. */
function distanceNotes(found: CompanyCard[], close: CompanyCard[]): string[] {
  if (found.length === close.length) return [];
  if (close.length === 0) return [`None of these companies is known to be within ${FAR_MILES} miles.`];
  const left = found.filter((card) => !close.includes(card));
  const unmeasured = left.filter(({ miles }) => miles === null);
  const far = left.length - unmeasured.length;
  const names = unmeasured.map(({ name, place }) => (place ? `${name} (${place})` : name));
  return [
    ...(far > 0 ? [`Not shown: ${far} more over ${FAR_MILES} miles away.`] : []),
    ...(names.length > 0 ? [`Not shown, no distance on file: ${names.join(", ")}.`] : []),
  ];
}

/** What a city search covered, and how to get distances. */
function stateNote(state: string, { results, hasMore }: FesToolOutput<"find_by_brand">): string {
  const where = `in ${stateName(state)}`;
  if (results.length === 0) return `Only companies ${where} were searched. Share a ZIP to see the nearest.`;
  const which = hasMore ? "some of the companies" : "companies";
  return `Only ${which} ${where}, not sorted by distance. Share a ZIP to see the nearest first.`;
}
