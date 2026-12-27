// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompanyCard } from "@whirl/backend/convex/fes/schemas";

import { FES_FIXTURES } from "@/test/fixtures/fes";
import { ListingNotes } from "./listing-notes";

/* The notes under a list of companies. The counting ones and the first two
   that say who is missing are from docs/fes/mcp-transcripts, the rest are ours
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

const BASE = FES_FIXTURES.flatMap(({ phase }) => (phase.fes?.tool === "nearby" ? phase.fes.output.results : []))[0];
const HOURS = {
  state: "as_published",
  text: "M - F 8:00a - 5:00p",
  openNow: "unknown",
  evidence: { label: "Company website", assertedBy: "company_says", source: null, sourceUrl: null, seenAt: null },
} as const;
const card = (known: { hours?: boolean; coverage?: "covered" | "unknown" }): CompanyCard => ({
  ...BASE,
  hours: known.hours ? HOURS : undefined,
  coverage: known.coverage && { state: known.coverage, reason: "", via: null, evidence: null },
});

/** What shows before anyone opens the details, and what is inside them. */
function shown(cards: CompanyCard[], notes: string[], hasMore = false) {
  const html = renderToStaticMarkup(<ListingNotes cards={cards} notes={notes} hasMore={hasMore} />);
  const text = (part: string) => part.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const inside = /<\/summary>([\s\S]*?)<\/details>/.exec(html)?.[1] ?? "";
  return { inView: text(html.replace(inside, "")), inside: text(inside) };
}

test("notes that count the list sit behind one line, and who is missing stays in view", () => {
  const { inView, inside } = shown([card({ coverage: "unknown" })], [...WHO_IS_MISSING, ...COUNTS], true);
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
  ["no hours, and an area nobody confirmed", [card({ hours: true, coverage: "unknown" }), card({ coverage: "covered" })], "Call first to confirm their hours and that they cover your area."],
  ["no hours", [card({ hours: true, coverage: "covered" }), card({ coverage: "covered" })], "Call first to confirm their hours."],
  ["no hours, in a search without a place", [card({})], "Call first to confirm their hours."],
  ["an area nobody confirmed", [card({ hours: true, coverage: "unknown" })], "Call first to confirm that they cover your area."],
])("the line says what to ask: %s", (_name: string, cards: CompanyCard[], line: string) => {
  expect(shown(cards, [])).toEqual({ inView: line, inside: "" });
});

test("with nothing left to confirm, every note stays in view", () => {
  expect(shown([card({ hours: true, coverage: "covered" })], COUNTS)).toEqual({ inView: COUNTS.join(" "), inside: "" });
});

test("an empty list keeps its notes, and says nothing without them", () => {
  const none = ["No Parts Suppliers within 50 mi of 94539."];
  expect(shown([], none).inView).toBe(none[0]);
  expect(renderToStaticMarkup(<ListingNotes cards={[]} notes={[]} hasMore={false} />)).toBe("");
});
