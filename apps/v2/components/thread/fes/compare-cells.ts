import type { CoverageState } from "@whirl/backend/convex/fes/schemas";

import {
  COVERAGE_COPY,
  coverageText,
  formatMiles,
  HOURS_NOT_CONFIRMED,
  NOT_ON_FILE,
  sourceName,
} from "./fes-format";

/* compare_companies sends every cell as text, with the directory's own
   shorthand in it: "unknown: Coverage not confirmed", "14.5 mi (Hayward, CA)",
   "M - F 7:00a - 4:00p (now closed)", "census_geocoder, cfesa". Each field
   reads here the way the other cards say the same fact. */
function readField(field: string, value: string): string {
  switch (field) {
    case "distance":
      return value.replace(/^(\d+(?:\.\d+)?) mi\b/, (typed, miles) => formatMiles(Number(miles)) ?? typed);
    case "coverage": {
      const [, state, reason] = /^(covered|edge|not_listed|unknown):\s*([\s\S]*)$/.exec(value) ?? [];
      return state ? coverageText(state as CoverageState, reason) : value;
    }
    // "now closed" was true when the answer was saved, not when it is read.
    case "hours":
      return value.replace(/\s*\(now [^)]*\)$/i, "");
    case "sources":
      return [...new Set(value.split(/,\s*/).map(sourceName))].join(", ");
    default:
      return value;
  }
}

const UNKNOWN = new Set([NOT_ON_FILE, HOURS_NOT_CONFIRMED, COVERAGE_COPY.unknown]);

/** One cell's words, and whether they say something the directory knows. */
export function compareCell(field: string, value: string | undefined): { text: string; known: boolean } {
  const text = readField(field, value?.trim() ?? "") || NOT_ON_FILE;
  return { text, known: !UNKNOWN.has(text) };
}
