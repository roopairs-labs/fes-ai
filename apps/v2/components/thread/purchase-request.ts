import {
  parseProductItem,
  PRODUCT_VENDOR_LABELS,
} from "@whirl/backend/convex/procurement/productUrl";

/* Reads a user's own prompt for "buy two of these <link>" and turns it into
   a purchase-request link to Orders. Deterministic on purpose: no model in
   the loop, nothing written, nothing sent. The link only prefills the
   Orders form; a person still reviews, approves, and checks out.

   It fires only when the prompt carries both a link the shared product-URL
   rulebook accepts and a clear sign of buying (a buy verb or a quantity),
   so "does this fit my unit? <link>" stays a plain question. */

export const MAX_REQUEST_QTY = 999;
const MAX_LINKS = 3;

export type PurchaseRequest = {
  url: string;
  title?: string;
  vendorLabel: string;
  qty: number;
  href: string;
};

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  single: 1,
  two: 2,
  pair: 2,
  couple: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  dozen: 12,
};

const WORD = Object.keys(NUMBER_WORDS)
  .sort((a, b) => b.length - a.length)
  .join("|");
const COUNT = `(\\d{1,4}|${WORD})`;

/* Candidate links: http(s) or a bare www. address, up to whitespace or a
   bracket; trailing sentence punctuation is trimmed afterwards. */
const LINK_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"'`()[\]{}]+/gi;

const BUY = "buy|purchase|order|re-?order|restock|procure";
const ASK = `${BUY}|get|grab|need|want`;
const BUY_VERB = new RegExp(`\\b(?:${BUY})\\b`, "i");
const NEGATED_PURCHASE = new RegExp(
  `\\b(?:not|don['’]t|never)\\s+(?:${ASK}|${COUNT})\\b`, "i",
);

/* Quantity phrasings, checked in order; the first hit wins. */
const QTY_PATTERNS: readonly RegExp[] = [
  new RegExp(`\\b(?:qty|quantity)\\s*[:=]?\\s*(\\d{1,4})\\b`, "i"),
  new RegExp(`\\bhalf\\s+a\\s+(dozen)\\b`, "i"),
  new RegExp(
    `\\b${COUNT}\\s+(?:of\\s+(?:these|those|this|that|them|it)|units?|pcs|pieces?|packs?|boxes|cases?|each)\\b`,
    "i",
  ),
  new RegExp(`(?:^|\\s)[x×]\\s?(\\d{1,4})\\b`, "i"),
  new RegExp(`\\b(\\d{1,4})\\s?[x×](?=\\s|$)`, "i"),
  new RegExp(
    `\\b(?:${ASK})\\s+(?:me\\s+|us\\s+)?(?:a\\s+)?${COUNT}\\b`,
    "i",
  ),
];

function trimLink(candidate: string): string {
  return candidate.replace(/[.,;:!?]+$/, "");
}

function countValue(token: string): number | null {
  const lower = token.toLowerCase();
  if (/^\d+$/.test(lower)) return Number(lower);
  return NUMBER_WORDS[lower] ?? null;
}

type QuantityHit = { value: number; /** Just "a"/"an": a count, not intent. */ weak: boolean };

// Keep a placeholder so removing a measurement cannot join a verb to a
// different number. A partial match on "2.5 of these" would otherwise give 5.
const COMPOUND_NUMBER = /\b\d+(?:(?:[.,]|\s*(?:[/×x\u2013\u2014-]|to)\s*)\d+)+/gi;
// Keep counts in “2 V-belts” and “2 w/ case”, but mask “12 V-battery”
// and “100 W/120 V bulb” even when a space separates the number and unit.
const MEASUREMENT = /\b\d+\s*(?:-\s*)?(?:["'′″]|(?:inches|inch|in|feet|foot|ft|mm|cm|volts?|amps?|watts?|hp|hz|psi|btu|lbs?|oz|gal|µf|uf|v(?!-belts?\b)|w(?!\/(?!\s*\d)))\b)/gi;
const PRICE_OR_SIGNED = /[$+−-]\s*\d+/g;

function findQuantity(text: string): QuantityHit | null {
  const prose = text
    .replace(LINK_PATTERN, " ")
    .replace(COMPOUND_NUMBER, "#")
    .replace(MEASUREMENT, "#")
    .replace(PRICE_OR_SIGNED, "#");
  for (const pattern of QTY_PATTERNS) {
    const m = pattern.exec(prose);
    if (!m) continue;
    if (/^half\s+a/i.test(m[0])) return { value: 6, weak: false };
    const value = countValue(m[1]);
    if (value === null) continue;
    return { value, weak: /^an?$/i.test(m[1]) };
  }
  return null;
}

/** The requested quantity, or null when the prompt names none. Numbers
 *  inside links never count. */
export function parseQuantity(text: string): number | null {
  return findQuantity(text)?.value ?? null;
}

/* A buy verb, or a real count ("two of these", "qty 3"). "Can I get a
   replacement?" names a count of one but isn't a purchase on its own. */
function hasBuyIntent(text: string): boolean {
  const prose = text
    .replace(LINK_PATTERN, " ")
    .replace(/\bin order to\b/gi, " ");
  if (NEGATED_PURCHASE.test(prose)) return false;
  if (BUY_VERB.test(prose)) return true;
  const hit = findQuantity(text);
  return hit !== null && !hit.weak;
}

/** Orders link, prefilled. URLSearchParams does the escaping. */
export function ordersHref(link: {
  url: string;
  qty: number;
  title?: string;
}): string {
  const params = new URLSearchParams({ url: link.url, qty: String(link.qty) });
  if (link.title) params.set("title", link.title);
  return `/orders#${params.toString()}`;
}

/**
 * Every purchase request a prompt asks for (at most three, one per
 * distinct product). The quantity applies only when there's exactly one
 * product; with several, each starts at 1 and gets set in Orders.
 */
export function findPurchaseRequests(text: string): PurchaseRequest[] {
  if (!text || !hasBuyIntent(text)) return [];

  const seen = new Set<string>();
  const links: { url: string; title?: string; vendorLabel: string }[] = [];
  for (const match of text.matchAll(LINK_PATTERN)) {
    const parsed = parseProductItem(trimLink(match[0]));
    if (!parsed || seen.has(parsed.itemKey)) continue;
    const { itemKey, vendor, ...link } = parsed;
    seen.add(itemKey);
    links.push({ ...link, vendorLabel: PRODUCT_VENDOR_LABELS[vendor] });
    if (links.length === MAX_LINKS) break;
  }
  if (links.length === 0) return [];

  const asked = links.length === 1 ? parseQuantity(text) : null;
  const qty =
    asked !== null && asked >= 1 && asked <= MAX_REQUEST_QTY ? asked : 1;

  return links.map((link) => ({
    ...link,
    qty,
    href: ordersHref({ url: link.url, qty, title: link.title }),
  }));
}
