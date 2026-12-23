// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompanyCard } from "@whirl/backend/convex/fes/schemas";

import { ListingRow } from "./listing-row";

const card: CompanyCard = {
  slug: "seattle-ice",
  name: "Seattle Ice Service",
  types: ["service-companies"],
  url: null,
  place: "Seattle, WA",
  miles: 4,
  phone: "206-555-0100",
  listedBy: ["Jackson"],
  cfesa: false,
  brands: [],
};

const row = (askedBrand: string | null) =>
  renderToStaticMarkup(
    <ListingRow card={card} index={1} selected={false} scrollIntoView={false} unmapped={false} askedBrand={askedBrand} onSelect={() => {}} onOpenProfile={() => {}} />,
  ).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Listed by on another brand's search (QA prompt 7)", () => {
  test("a Hoshizaki search notes that the Jackson listing is for a different brand", () => {
    expect(row("Hoshizaki")).toContain("This listing is for Jackson, not Hoshizaki.");
  });

  test("a Jackson search, or no brand at all, shows the plain label", () => {
    expect(row("Jackson")).not.toContain("This listing is for");
    expect(row(null)).not.toContain("This listing is for");
    expect(row(null)).toContain("Listed by Jackson");
  });
});
