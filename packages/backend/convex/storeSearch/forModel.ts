import { frameWebData } from "../inference/dataFrame";
import { PRODUCT_VENDOR_LABELS } from "../procurement/productUrl";
import { listingsInOrder, priceText, storeNotes } from "./listings";
import { STORE_SEARCH_TOOL_NAME, type StoreAnswer } from "./types";

/* What the assistant reads about a store search, in the order of the card.
   Sellers write the titles, so those are framed as web text and our own words
   stay outside the frame. */

export function storesForModel(term: string, stores: readonly StoreAnswer[]): string {
  if (stores.every(({ status }) => status === "failed")) {
    return "No store answered, so nothing was found or ruled out. Say so, and offer to try again in a minute.";
  }
  const listings = listingsInOrder(stores).map(
    ({ title, priceCents, store }, index) =>
      `${index + 1}. ${title} | ${priceText(priceCents)} | ${PRODUCT_VENDOR_LABELS[store]}`,
  );
  if (listings.length === 0) {
    return [
      `No products found for "${term}". Suggest the part number, or fewer words.`,
      ...storeNotes(stores),
    ].join("\n");
  }
  return [
    frameWebData(STORE_SEARCH_TOOL_NAME, [`Searched for: ${term}`, ...listings].join("\n")),
    ...storeNotes(stores),
    "The user sees these as cards in this order, with prices and links, so don't list them again. Nothing here says a part fits or is in stock: never claim either, and tell them to match the model and part number before requesting one.",
  ].join("\n");
}

/** A search still in its box, on a later turn. */
export function waitingForModel(term: string): string {
  return `whirl put a store search for "${term}" on screen in a box with a Search button. The user hasn't pressed it, so nothing was sent or found. Don't say it ran.`;
}
