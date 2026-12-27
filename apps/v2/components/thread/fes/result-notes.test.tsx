// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompanyCard, FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { FES_FIXTURES } from "@/test/fixtures/fes";
import { ListingResults } from "./listing-results";

/* The notes under a list of companies. The ones that count, and the first two
   about who is missing, are from docs/fes/mcp-transcripts. The rest are ours
   (convex/fes/nearestFirst.ts). */
const COUNTS = [
  "Hours on file for 1 of 16 results; 15 unknown and kept.",
  "Coverage not confirmed for 15 of 15 results: no confirmed service area is on file. Unknown is not a no.",
  "4 of these companies have a service area on file that is not confirmed yet; it is not used for coverage.",
];
const WHO_IS_MISSING = [
  "38 matching companies have no mapped location, so distance is unknown and they are left out.",
  "Left out 1 closed now by their published hours.",
  "Not shown: 4 more over 100 miles away.",
  "Not shown, no distance on file: Supreme Q Service (Glendale, CA).",
  "None of these companies is known to be within 100 miles.",
  "Only some of the companies in Texas, not sorted by distance. Share a ZIP to see the nearest first.",
];

const [COMPANY] = FES_FIXTURES.flatMap(({ phase }) => (phase.fes?.tool === "nearby" ? phase.fes.output.results : []));
const HOURS: CompanyCard["hours"] = {
  state: "as_published",
  text: "M - F 8:00a - 5:00p",
  openNow: "unknown",
  evidence: { label: "Company website", assertedBy: "company_says", source: null, sourceUrl: null, seenAt: null },
};
const card = (known: { hours?: boolean; coverage?: "covered" | "unknown" }): CompanyCard => ({
  ...COMPANY,
  hours: known.hours ? HOURS : undefined,
  coverage: known.coverage && { state: known.coverage, reason: "", via: null, evidence: null },
});

/** The notes in view, and the ones inside the details. */
function notesUnder(results: CompanyCard[], notes: string[], hasMore = false) {
  const result: FesResultFor<"fes_listings"> = {
    tool: "search_companies",
    input: {},
    output: { results: results.map((one, i) => ({ ...one, slug: `company-${i}` })), notes, hasMore },
  };
  const html = renderToStaticMarkup(<ListingResults result={result} animate={false} />);
  const under = html.slice(html.lastIndexOf(results.length > 0 ? "</ol>" : "wider search."));
  const inside = /<\/summary>([\s\S]*?)<\/details>/.exec(under)?.[1] ?? "";
  const text = (part: string) => part.replace("wider search.", "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { inView: text(under.replace(inside, "")), inside: text(inside) };
}

test("notes that count the list sit behind one line, and who is missing stays in view", () => {
  const { inView, inside } = notesUnder([card({ coverage: "unknown" })], [...WHO_IS_MISSING, ...COUNTS], true);
  expect(inside).toBe(COUNTS.join(" "));
  expect(inView).toBe(
    [
      "Call first to confirm their hours and that they cover your area. Details",
      ...WHO_IS_MISSING,
      "More companies match. Ask to narrow it down.",
    ].join(" "),
  );
});

test.each([
  ["hours and coverage", [card({ hours: true, coverage: "unknown" }), card({ coverage: "covered" })], "Call first to confirm their hours and that they cover your area."],
  ["hours", [card({ hours: true, coverage: "covered" }), card({ coverage: "covered" })], "Call first to confirm their hours."],
  ["hours, in a search without a place", [card({})], "Call first to confirm their hours."],
  ["coverage", [card({ hours: true, coverage: "unknown" })], "Call first to confirm that they cover your area."],
])("the line asks for what a company is missing: %s", (_missing: string, results: CompanyCard[], line: string) => {
  expect(notesUnder(results, [])).toEqual({ inView: line, inside: "" });
});

test("with nothing left to confirm, every note stays in view", () => {
  const known = [card({ hours: true, coverage: "covered" })];
  expect(notesUnder(known, COUNTS)).toEqual({ inView: COUNTS.join(" "), inside: "" });
  expect(notesUnder(known, [])).toEqual({ inView: "", inside: "" });
});

test("a note written for whoever called the directory reads as one for a person", () => {
  const { inView } = notesUnder([card({})], ["12 more within 100 mi; raise limit to see them."]);
  expect(inView).toBe("Call first to confirm their hours. 12 more within 100 miles. Ask to see them.");
});

test("an empty list keeps its notes and doesn't say to call", () => {
  const none = "No Parts Suppliers within 50 mi of 94539.";
  expect(notesUnder([], [none])).toEqual({ inView: none, inside: "" });
});
