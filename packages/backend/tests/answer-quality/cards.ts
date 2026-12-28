import { LOCATOR_TOOL_NAME } from "../../convex/fes/locatorTypes";
import { askedBrand, otherBrandListings } from "../../convex/fes/provenance";
import type { SavedResult } from "./toolbox";

/** One company card, whichever tool it came from. */
export type Card = {
  /** The directory slug, or the name on a manufacturer's list. */
  key: string;
  name: string;
  miles: number | null;
  phone: string | null;
  /** Its confirmed service area holds the place asked about. */
  isCovered: boolean;
  /** Its confirmed service area gets there, if only just. */
  isReached: boolean;
  /** Cards sort by group, then by distance inside it. */
  group: number;
};

/** The cards a listing result draws, in screen order. Empty for other results. */
export function cardsOf(saved: SavedResult | null): Card[] {
  if (!saved) return [];
  if (saved.tool === LOCATOR_TOOL_NAME) {
    return saved.output.results.map(({ name, miles, phone, labelKind }) => ({
      key: name,
      name,
      miles,
      phone,
      isCovered: false,
      isReached: false,
      group: labelKind === "listed_by" ? 0 : 1,
    }));
  }
  if (saved.tool !== "nearby" && saved.tool !== "search_companies" && saved.tool !== "find_by_brand") return [];
  const brand = askedBrand(saved);
  return saved.output.results.map((row) => {
    const isCovered = row.coverage?.state === "covered";
    const isOtherBrand = otherBrandListings(row, brand).length > 0;
    return {
      key: row.slug,
      name: row.name,
      miles: row.miles,
      phone: row.phone,
      isCovered,
      isReached: isCovered || row.coverage?.state === "edge",
      group: (isOtherBrand ? 2 : 0) + (saved.tool === "nearby" && !isCovered ? 1 : 0),
    };
  });
}

const LEGAL_ENDING = /,?\s+(?:inc|llc|corp|co|ltd)\.?$/i;
/** Only the words, in lower case, so punctuation can't hide a name. */
export const wordsOf = (text: string) => text.toLowerCase().replace(/&/g, " and ").replace(/['\u2019]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** The companies on these cards that a text names, in full or by their first
 *  two words when no other card starts with the same two. */
export function cardsNamed(text: string, cards: Card[]): Card[] {
  const said = ` ${wordsOf(text)} `;
  const isNamed = (card: Card) => {
    const full = wordsOf(card.name.replace(/\s*\(.*\)\s*$/, "").replace(LEGAL_ENDING, ""));
    const short = full.split(" ").slice(0, 2).join(" ");
    const isClear = short.length >= 6 && cards.every((other) => other.name === card.name || !wordsOf(other.name).startsWith(short));
    return said.includes(` ${full} `) || (isClear && said.includes(` ${short} `));
  };
  const named = new Map(cards.filter(isNamed).map((card) => [card.name, card]));
  return [...named.values()];
}
