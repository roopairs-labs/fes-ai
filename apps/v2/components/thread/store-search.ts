import type { Product, Store } from "@whirl/backend/convex/procurement/catalog";
import { PRODUCT_VENDOR_LABELS } from "@whirl/backend/convex/procurement/productUrl";
import { MAX_REQUEST_QTY } from "./purchase-request";

/* In-chat store search, the pure half. A user's own prompt that sounds
   like finding or buying a product earns a "Find in stores" button; the
   search itself only ever sends a term the person typed into the panel,
   never the prompt or anything else from the chat. */

export type { Store };

/** One real result, remembered with the store it came from so a
 *  selection survives switching stores or searching again. */
export type Listing = Product & { store: Store };

export const STORES: readonly Store[] = ["homedepot", "lowes", "amazon"];
export const MAX_COMPARE = 3;
export const MAX_RESULTS = 5;
const MAX_TERM = 120;

const COUNT =
  "(?:\\d{1,4}|two|three|four|five|six|seven|eight|nine|ten|dozen|a\\s+few|a\\s+couple(?:\\s+of)?)";

/* Phrasings that mean "help me get a product". Checked against the
   prompt only on the device; nothing here leaves the browser. */
const PRODUCT_INTENT: readonly RegExp[] = [
  /\b(?:buy|purchase|purchasing|reorder|re-order|restock|procure|shop\s+for)\b/i,
  /\border\s+(?:a|an|some|more|another|new|replacements?|spares?|\d{1,4})\b/i,
  /\bwhere\s+(?:can|do|could|should|would)\s+(?:i|we|you)\s+(?:get|find|buy|source|order|pick\s+up)\b/i,
  /\bwhere\s+to\s+(?:get|find|buy|source|order)\b/i,
  /\b(?:looking|searching|shopping)\s+for\s+(?:a|an|some|the)?\s*(?:new\s+|replacement\s+|spare\s+)?(?:part|replacement|unit|model|filter|motor|capacitor|thermostat|compressor|belt|valve|pump|sensor|switch|fan|blower)s?\b/i,
  new RegExp(`\\bneed\\s+(?:${COUNT}\\s+)?(?:a\\s+)?(?:new|replacement|spare)\\b`, "i"),
  new RegExp(`\\bneed\\s+${COUNT}\\s+(?!minutes?|hours?|days?|weeks?|times?|ways?|ideas?|examples?|steps?)\\w`, "i"),
  /\breplacement\s+(?:part|parts|for|unit|model|filter|motor|capacitor|thermostat|compressor|belt|valve|pump|sensor|board)\b/i,
  /\bfind\s+(?:me\s+)?(?:a|an|the)?\s*(?:replacement|compatible|part|model)\b/i,
  /\b(?:compatible|oem|aftermarket)\s+(?:part|replacement|filter|model)\b/i,
  /\b(?:part|model)\s*(?:number|no\.?|#)/i,
  /\bin\s+stock\b/i,
  /\b(?:price|prices|pricing|cost)\s+(?:of|for|on)\b/i,
  /\bhow\s+much\s+(?:is|are|does|do)\s+(?:a|an|the)\b/i,
  /\b(?:cheapest|best\s+price)\b/i,
];

/* Common false friends: a work order, "in order to". */
const NOT_SHOPPING = /\b(?:in\s+order\s+to|work\s+orders?|order\s+of)\b/gi;

/** Whether the prompt reads like finding or buying a product, link or no
 *  link. Only decides if the explicit search button shows. */
export function wantsStoreSearch(text: string): boolean {
  if (!text) return false;
  const prose = text.replace(NOT_SHOPPING, " ");
  return PRODUCT_INTENT.some((pattern) => pattern.test(prose));
}

export type TermCheck = { ok: true; term: string } | { ok: false; message: string };

/** The server's own rule, checked first so a bad term never leaves. */
export function checkTerm(raw: string): TermCheck {
  const term = raw.trim().replace(/\s+/g, " ");
  if (term.length < 2)
    return { ok: false, message: "Type a product name or model number." };
  if (term.length > MAX_TERM)
    return { ok: false, message: "Keep the search under 120 characters." };
  if (/@|https?:\/\/|www\./i.test(term))
    return {
      ok: false,
      message: "Search by keyword or model number, not a link or email.",
    };
  return { ok: true, term };
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** The store's listed USD price, or "Check price" when it gave none. */
export function listedPrice(priceCents: number | null): string {
  return priceCents === null ? "Check price" : usd.format(priceCents / 100);
}

export function storeLabel(store: Store): string {
  return PRODUCT_VENDOR_LABELS[store];
}

export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Tag raw results with their store, first MAX_RESULTS distinct URLs. */
export function toListings(products: readonly Product[], store: Store): Listing[] {
  const seen = new Set<string>();
  const listings: Listing[] = [];
  for (const product of products) {
    if (seen.has(product.url)) continue;
    seen.add(product.url);
    listings.push({ ...product, store });
    if (listings.length === MAX_RESULTS) break;
  }
  return listings;
}

/** Add or remove a listing by URL. A fourth pick is refused, not swapped. */
export function toggleSelection(selected: readonly Listing[], listing: Listing): Listing[] {
  if (selected.some((item) => item.url === listing.url))
    return selected.filter((item) => item.url !== listing.url);
  if (selected.length >= MAX_COMPARE) return [...selected];
  return [...selected, listing];
}

/** Quantity carried into review: the prompt's own, else 1. */
export function reviewQty(asked: number | null): number {
  return asked !== null && Number.isInteger(asked) && asked >= 1 && asked <= MAX_REQUEST_QTY ? asked : 1;
}
