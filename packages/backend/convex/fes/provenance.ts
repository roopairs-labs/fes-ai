import type { CompanyCard, FesResult } from "./schemas";

/* "Listed by Jackson" on a Hoshizaki search reads like a Hoshizaki
   credential (QA prompt 7). A Listed by label belongs to one brand, so when
   a card's only listings are for brands other than the one asked about, it
   says so and sorts after the companies tied to the asked brand. Shared by
   the model digest and the cards so the two can't disagree. */

const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "");

function sameBrand(a: string, b: string): boolean {
  const left = normalize(a);
  const right = normalize(b);
  return left.length > 0 && right.length > 0 && (left === right || left.includes(right) || right.includes(left));
}

/** The brand a listings result was asked about, if any. */
export function askedBrand(result: FesResult): string | null {
  if (result.tool === "find_by_brand") return result.output.brand.name;
  if (result.tool === "search_companies" && typeof result.input.brand === "string") {
    return result.input.brand;
  }
  return null;
}

/** The card's Listed by brands when none of them is the asked brand. */
export function otherBrandListings(card: Pick<CompanyCard, "listedBy">, brand: string | null): string[] {
  if (!brand || card.listedBy.length === 0) return [];
  return card.listedBy.some((listed) => sameBrand(listed, brand)) ? [] : card.listedBy;
}

/** A directory note that counts the list it sent, such as "Hours on file for
 *  1 of 16 results". Every card says its own part of it. */
export function countsTheList(note: string): boolean {
  return /\d of /.test(note);
}

/** Stable: cards listed only for other brands move after the rest. */
export function rankForBrand<T extends Pick<CompanyCard, "listedBy">>(cards: T[], brand: string | null): T[] {
  if (!brand) return cards;
  const tied = cards.filter((card) => otherBrandListings(card, brand).length === 0);
  const other = cards.filter((card) => otherBrandListings(card, brand).length > 0);
  return [...tied, ...other];
}
