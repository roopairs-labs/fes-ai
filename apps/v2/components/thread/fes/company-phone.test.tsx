// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LocatorResult } from "@whirl/backend/convex/fes/locatorTypes";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { FES_FIXTURES } from "@/test/fixtures/fes";
import { LOCATOR_FIXTURES } from "@/test/fixtures/fes-locator";
import { ListingRow } from "./listing-row";
import { LocatorRow } from "./locator-results";
import { mapViewFromListings } from "./map/map-view";
import { SelectedCompanyCard } from "./map/selected-company-card";

const listings = FES_FIXTURES.find(({ id }) => id === "listings-one")!.phase.fes as FesResultFor<"fes_listings">;
const locators = LOCATOR_FIXTURES.find(({ id }) => id === "locator-mixed")!.phase.fes as LocatorResult;
const map = mapViewFromListings(listings, "v");
const row = { index: 1, selected: false, scrollIntoView: false, unmapped: false, onSelect() {}, onOpenProfile() {} };

/** Every place with a way to call a company from a list of results. */
const PLACES: [string, (phone: string) => ReactNode][] = [
  ["a directory row", (phone) => <ListingRow {...row} card={{ ...listings.output.results[0], phone }} />],
  ["a public locator row", (phone) => <LocatorRow {...row} row={{ ...locators.output.results[0], phone }} />],
  [
    "the company picked on the map",
    (phone) => <SelectedCompanyCard company={{ ...map.companies[0], phone }} index={1} mapped view={map} onDismiss={() => {}} />,
  ],
];

describe.each(PLACES)("the phone on %s", (_place: string, show: (phone: string) => ReactNode) => {
  test.each(["408-362-5684", "408.362.5684", "(408) 362-5684"])("%s reads like every other number", (typed: string) => {
    const html = renderToStaticMarkup(show(typed));
    expect(html).toContain('href="tel:4083625684"');
    expect(html).toContain('aria-label="Call (408) 362-5684"');
    expect(html).toContain('title="Call (408) 362-5684"');
  });

  test("a number that has no link to dial is shown", () => {
    const html = renderToStaticMarkup(show("1-800-FLATTOP"));
    expect(html.replace(/<[^>]+>/g, " ")).toContain("1-800-FLATTOP");
    expect(html).not.toMatch(/tel:|No phone on file/);
  });
});
