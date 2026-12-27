import type { Product, Store } from "../procurement/catalog";
import { PRODUCT_VENDOR_LABELS } from "../procurement/productUrl";
import type { StoreAnswer } from "./types";

/* What the stores answered, as the list and the sentences the card shows.
   The assistant reads the same list in the same order, so "the third one"
   means the same product to both. Only types and labels are imported, so the
   web app can read this without the backend behind it. */

export type Listing = Product & { store: Store };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function priceText(priceCents: number | null): string {
  return priceCents === null ? "No price listed" : usd.format(priceCents / 100);
}

/** "Home Depot, Lowe's and Amazon". */
export function joinWords(words: readonly string[], last: "and" | "or" = "and"): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;
}

export function storeNames(stores: readonly Store[]): string {
  return joinWords(stores.map((store) => PRODUCT_VENDOR_LABELS[store]));
}

/** Each store's best match first, then each store's second, and so on. */
export function listingsInOrder(answers: readonly StoreAnswer[]): Listing[] {
  return answers
    .flatMap((answer) =>
      answer.status === "ok"
        ? answer.products.map((product, rank) => ({ rank, listing: { ...product, store: answer.store } }))
        : [],
    )
    .sort((a, b) => a.rank - b.rank)
    .map(({ listing }) => listing);
}

/** What the list can't show: the stores that didn't answer, and the ones that
 *  had nothing while another store did. */
export function storeNotes(answers: readonly StoreAnswer[]): string[] {
  const failed = answers.filter(({ status }) => status === "failed").map(({ store }) => store);
  const empty = answers.flatMap((answer) =>
    answer.status === "ok" && answer.products.length === 0 ? [answer.store] : [],
  );
  const notes: string[] = [];
  if (failed.length > 0) {
    notes.push(`${storeNames(failed)} didn't answer, so ${failed.length === 1 ? "its" : "their"} products aren't shown.`);
  }
  if (empty.length > 0 && listingsInOrder(answers).length > 0) notes.push(`${storeNames(empty)} had no matches.`);
  return notes;
}
