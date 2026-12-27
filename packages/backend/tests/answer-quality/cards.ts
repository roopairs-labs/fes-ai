import { LOCATOR_TOOL_NAME } from "../../convex/fes/locatorTypes";
import { askedBrand, otherBrandListings } from "../../convex/fes/provenance";
import type { SavedResult } from "./toolbox";

/** One company card, whichever tool it came from. */
export type Card = {
  /** The directory slug, or the name on a manufacturer's list. */
  key: string;
  name: string;
  miles: number | null;
  /** Cards sort by group, then by distance inside it. */
  group: number;
};

/** The cards a listing result draws, in screen order. Empty for other results. */
export function cardsOf(saved: SavedResult | null): Card[] {
  if (!saved) return [];
  if (saved.tool === LOCATOR_TOOL_NAME) {
    return saved.output.results.map(({ name, miles, labelKind }) => ({
      key: name,
      name,
      miles,
      group: labelKind === "listed_by" ? 0 : 1,
    }));
  }
  if (saved.tool !== "nearby" && saved.tool !== "search_companies" && saved.tool !== "find_by_brand") return [];
  const brand = askedBrand(saved);
  return saved.output.results.map((row) => {
    const isUncovered = saved.tool === "nearby" && row.coverage?.state !== "covered";
    const isOtherBrand = otherBrandListings(row, brand).length > 0;
    return { key: row.slug, name: row.name, miles: row.miles, group: (isOtherBrand ? 2 : 0) + (isUncovered ? 1 : 0) };
  });
}
