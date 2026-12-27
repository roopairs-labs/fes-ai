/* The rules of a purchase request, as plain data: the statuses it moves
   through, who may move it, the field limits the server enforces, and the
   small parsers the forms use. No React and no Convex here, so it all runs
   in tests as is. The server checks everything again; this only keeps the
   UI from offering a button that can't work. Product links go through the
   server's own parser, so the form and the server agree on what counts. */

import {
  parseProductUrl,
  PRODUCT_VENDOR_LABELS,
  productVendor,
} from "@whirl/backend/convex/procurement/productUrl";

/** The stores a request can point at, in the order we list them. */
export const SUPPORTED_STORES: readonly string[] = Object.values(PRODUCT_VENDOR_LABELS);

export const ORDER_STATUSES = [
  "requested",
  "approved",
  "declined",
  "cancelled",
  "ordered",
  "shipped",
  "delivered",
  "lost",
  "refunded",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type OrderEvent =
  | "approve"
  | "decline"
  | "cancel"
  | "record"
  | "ship"
  | "deliver";

/** Matches convex/procurement.ts. Keep the two in step. */
export const ORDER_LIMITS = {
  title: 160,
  shipTo: 240,
  po: 80,
  orderNumber: 96,
  trackingNumber: 100,
  carrier: 60,
  url: 2048,
  minQuantity: 1,
  maxQuantity: 999,
  minCents: 1,
  maxCents: 100_000_000,
} as const;

export type Viewer = { userId: string; canApprove: boolean };

type Movable = { status: OrderStatus; requestedBy: string; buyerId?: string };
type HistoryEntry = { status: OrderStatus; by: string };

/* Which events each status accepts at all, before asking who is asking. */
const NEXT: Record<OrderStatus, readonly OrderEvent[]> = {
  requested: ["approve", "decline", "cancel"],
  approved: ["record", "cancel"],
  ordered: ["ship", "deliver"],
  shipped: ["deliver"],
  declined: [],
  cancelled: [],
  delivered: [],
  lost: [],
  refunded: [],
};

/** The approver who said yes is the order's only buyer until they record
 *  it, so two people can't both check out the same thing. */
export function isBuyer(order: Movable, viewer: Viewer): boolean {
  return viewer.canApprove && order.buyerId !== undefined && order.buyerId === viewer.userId;
}

/** The events this viewer may send for this order right now. The person
 *  who asked can cancel while it waits. Once approved, only its buyer can
 *  record or cancel it. Approvers do everything else. */
export function availableEvents(order: Movable, viewer: Viewer): OrderEvent[] {
  return NEXT[order.status].filter((event) => {
    if (order.status === "approved") return isBuyer(order, viewer);
    if (viewer.canApprove) return true;
    return (
      event === "cancel" &&
      order.status === "requested" &&
      order.requestedBy === viewer.userId
    );
  });
}

/** Who said yes (and so is buying it): the latest "approved" step. */
export function approverName(history: readonly HistoryEntry[]): string | null {
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].status === "approved") return history[index].by;
  }
  return null;
}

export function isClosed(status: OrderStatus): boolean {
  return NEXT[status].length === 0;
}

export type OrderFilter = "attention" | "open" | "closed" | "all";

export const ORDER_FILTERS: { value: OrderFilter; label: string }[] = [
  { value: "attention", label: "Needs approval" },
  { value: "open", label: "In progress" },
  { value: "closed", label: "Done" },
  { value: "all", label: "All" },
];

export function matchesFilter(status: OrderStatus, filter: OrderFilter): boolean {
  switch (filter) {
    case "attention":
      return status === "requested";
    case "open":
      return status === "approved" || status === "ordered" || status === "shipped";
    case "closed":
      return isClosed(status);
    case "all":
      return true;
  }
}

/** The number on each filter. Needs approval is its own list on the server,
 *  so it covers every order: "25+" when more are waiting than have loaded.
 *  The others count the orders loaded so far. */
export function filterCounts(
  loaded: readonly { status: OrderStatus }[],
  waiting: { results: readonly unknown[]; status: string },
): Record<OrderFilter, string> {
  const count = (filter: OrderFilter) =>
    String(loaded.filter((order) => matchesFilter(order.status, filter)).length);
  return {
    attention: `${waiting.results.length}${waiting.status === "Exhausted" ? "" : "+"}`,
    open: count("open"),
    closed: count("closed"),
    all: count("all"),
  };
}

/** Every waiting request that was loaded has been decided and more are behind
 *  them. A loaded page never refills by itself, so the list has to ask. */
export function waitingRanOut(waiting: { results: readonly unknown[]; status: string }): boolean {
  return waiting.results.length === 0 && waiting.status === "CanLoadMore";
}

/* ---------- money ---------- */

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatCents(cents: number): string {
  return USD.format(cents / 100);
}

/* Optional "$", then either plain digits or digits grouped in threes with
   commas, then up to two decimals. "1,25", "12,34,567", "1 000" and "1." are
   refused rather than guessed at. */
const DOLLARS = /^\$?(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/;

/** "$1,234.5" or "1234.50" to 123450. Null for anything that isn't a
 *  well-formed nonnegative USD amount with at most two decimals. Spaces are
 *  allowed only around the amount, never inside it. */
export function parseDollars(input: string): number | null {
  const match = DOLLARS.exec(input.trim());
  if (!match) return null;
  const [, whole, fraction = ""] = match;
  const cents = Number(whole.replace(/,/g, "")) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

/* ---------- links ---------- */

/** "Home Depot" for a Home Depot link, else the bare host, for labels. */
export function storeHost(input: string): string {
  const vendor = productVendor(input);
  if (vendor) return PRODUCT_VENDOR_LABELS[vendor];
  try {
    return new URL(input).hostname.replace(/^www\./, "");
  } catch {
    return "the store";
  }
}

/* ---------- prefill ---------- */

export type RequestPrefill = { url: string; title: string; quantity: string };

/** Reads ?url=, ?qty= and ?title= into form values. Nothing is trusted or
 *  sent: the person still reviews and submits. A link the server would
 *  refuse never reaches the form; `rejectedUrl` says one was dropped. Null
 *  when none of the three are there. */
export function readPrefill(
  search: string,
): (RequestPrefill & { rejectedUrl: boolean }) | null {
  const params = new URLSearchParams(search);
  const rawUrl = params.get("url")?.trim() ?? "";
  const rawTitle = params.get("title")?.trim() ?? "";
  const qty = params.get("qty")?.trim() ?? "";
  if (!rawUrl && !rawTitle && !qty) return null;
  const parsed = rawUrl ? parseProductUrl(rawUrl) : null;
  const quantity =
    /^\d{1,3}$/.test(qty) && Number(qty) >= ORDER_LIMITS.minQuantity ? String(Number(qty)) : "";
  return {
    url: parsed?.url ?? "",
    title: cleanTitle(rawTitle || parsed?.title || ""),
    quantity,
    rejectedUrl: Boolean(rawUrl) && !parsed,
  };
}

/** The chat hands products over in the hash (#url=...) so the link never
 *  reaches a server log; older links use the query. The hash wins. */
export function readPrefillFrom(location: {
  search: string;
  hash: string;
}): (RequestPrefill & { rejectedUrl: boolean }) | null {
  return readPrefill(location.hash.slice(1)) ?? readPrefill(location.search);
}

/* Control and direction-override characters are refused by the server, so
   they are stripped from anything prefilled rather than failing later. */
function cleanTitle(title: string): string {
  return title
    .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, ORDER_LIMITS.title);
}

/** A pasted multi-line address as one line: "Store 12\n100 Main St" to
 *  "Store 12, 100 Main St". Trailing commas on a line aren't doubled. */
export function oneLine(input: string): string {
  return input
    .split(/[\r\n]+/)
    .map((line) => line.replace(/\s+/g, " ").trim().replace(/,+$/, "").trim())
    .filter(Boolean)
    .join(", ");
}

/** "Home Depot, Lowe's, Amazon or Grainger". */
export function storeList(): string {
  return `${SUPPORTED_STORES.slice(0, -1).join(", ")} or ${SUPPORTED_STORES.at(-1)}`;
}

/* ---------- the request form ---------- */

export type RequestDraft = {
  url: string;
  title: string;
  quantity: string;
  maxPrice: string;
  shipTo: string;
  po: string;
};

export const EMPTY_DRAFT: RequestDraft = {
  url: "",
  title: "",
  quantity: "1",
  maxPrice: "",
  shipTo: "",
  po: "",
};

export type RequestInput = {
  url: string;
  title: string;
  quantity: number;
  maxCents: number;
  shipTo: string;
  po?: string;
};

export type DraftErrors = Partial<Record<keyof RequestDraft, string>>;

export function validateDraft(
  draft: RequestDraft,
): { ok: true; input: RequestInput } | { ok: false; errors: DraftErrors } {
  const errors: DraftErrors = {};
  const url = parseProductUrl(draft.url.trim());
  if (!url)
    errors.url = `Paste a US product link from ${storeList()}.`;

  const title = draft.title.trim();
  if (!title) errors.title = "Say what you're buying.";
  else if (title.length > ORDER_LIMITS.title)
    errors.title = `Keep it under ${ORDER_LIMITS.title} characters.`;

  const quantity = Number(draft.quantity);
  if (
    !/^\d+$/.test(draft.quantity.trim()) ||
    quantity < ORDER_LIMITS.minQuantity ||
    quantity > ORDER_LIMITS.maxQuantity
  )
    errors.quantity = `Pick a quantity from ${ORDER_LIMITS.minQuantity} to ${ORDER_LIMITS.maxQuantity}.`;

  const maxCents = parseDollars(draft.maxPrice);
  if (maxCents === null || maxCents < ORDER_LIMITS.minCents)
    errors.maxPrice = "Enter the most this can cost, like 249.99.";
  else if (maxCents > ORDER_LIMITS.maxCents)
    errors.maxPrice = `That's over the ${formatCents(ORDER_LIMITS.maxCents)} limit.`;

  const shipTo = oneLine(draft.shipTo);
  if (!shipTo) errors.shipTo = "Where should it ship?";
  else if (shipTo.length > ORDER_LIMITS.shipTo)
    errors.shipTo = `Keep it under ${ORDER_LIMITS.shipTo} characters.`;

  const po = draft.po.trim();
  if (po.length > ORDER_LIMITS.po) errors.po = `Keep it under ${ORDER_LIMITS.po} characters.`;

  if (Object.keys(errors).length > 0 || !url || maxCents === null) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    input: {
      url: url.url,
      title,
      quantity,
      maxCents,
      shipTo,
      ...(po ? { po } : {}),
    },
  };
}

/** A fresh idempotency key for one form session. Retries reuse it, so a
 *  double click or a flaky network can never file the same request twice.
 *  8 to 72 of [A-Za-z0-9_-], per the server. */
export function newRequestKey(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "")
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
  return `po_${random}`.slice(0, 72);
}

/* ---------- fulfillment forms ---------- */

export type RecordDraft = { orderNumber: string; total: string };

/** What to do about a total over the limit. The buyer may have paid
 *  already, and cancelling or ordering again then makes it worse, so the
 *  copy splits "not bought yet" from "already paid". */
export function overLimitText(maxCents: number, canReconcile = false): string {
  const next = canReconcile
    ? 'Open "Already paid over the limit?" below to record the receipt.'
    : "Ask your team's owner to reconcile it.";
  return `That's over the ${formatCents(maxCents)} limit, so it can't be recorded here. Not bought yet? Cancel and ask again with a higher limit. Already paid? Don't cancel or reorder. ${next}`;
}

/** The total can't pass the request's limit; the server holds that line. */
export function validateRecord(
  draft: RecordDraft,
  maxCents: number,
  canReconcile = false,
): { ok: true; orderNumber: string; totalCents: number } | { ok: false; error: string } {
  const orderNumber = draft.orderNumber.trim();
  if (!orderNumber) return { ok: false, error: "Add the order number from the store's receipt." };
  if (orderNumber.length > ORDER_LIMITS.orderNumber)
    return { ok: false, error: `Order numbers stop at ${ORDER_LIMITS.orderNumber} characters.` };
  const totalCents = parseDollars(draft.total);
  if (totalCents === null)
    return { ok: false, error: "Enter the total you paid, like 249.99." };
  if (totalCents > maxCents)
    return {
      ok: false,
      error: overLimitText(maxCents, canReconcile),
    };
  return { ok: true, orderNumber, totalCents };
}

export type ShipDraft = { carrier: string; trackingNumber: string };

export function validateShip(
  draft: ShipDraft,
): { ok: true; carrier: string; trackingNumber: string } | { ok: false; error: string } {
  const carrier = draft.carrier.trim();
  const trackingNumber = draft.trackingNumber.trim();
  if (!carrier) return { ok: false, error: "Which carrier is bringing it?" };
  if (carrier.length > ORDER_LIMITS.carrier)
    return { ok: false, error: `Carrier names stop at ${ORDER_LIMITS.carrier} characters.` };
  if (!trackingNumber) return { ok: false, error: "Add the tracking number." };
  if (trackingNumber.length > ORDER_LIMITS.trackingNumber)
    return { ok: false, error: `Tracking numbers stop at ${ORDER_LIMITS.trackingNumber} characters.` };
  return { ok: true, carrier, trackingNumber };
}

/** A tracking page for the big carriers; null when we can't be sure. */
export function trackingUrl(carrier: string, trackingNumber: string): string | null {
  const number = encodeURIComponent(trackingNumber.trim());
  switch (carrier.trim().toLowerCase()) {
    case "ups":
      return `https://www.ups.com/track?tracknum=${number}`;
    case "fedex":
      return `https://www.fedex.com/fedextrack/?trknbr=${number}`;
    case "usps":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${number}`;
    case "dhl":
      return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${number}`;
    default:
      return null;
  }
}

/* ---------- time ---------- */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Short and relative, for list rows: "Just now", "12 min ago", "Dec 3". */
export function formatAgo(at: number, now: number): string {
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return "Just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} hr ago`;
  if (elapsed < 2 * DAY) return "Yesterday";
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(at);
}

/** Exact, for history: "Dec 3, 2026, 2:14 PM". */
export function formatWhen(at: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

/* ---------- reconciling a stuck checkout ---------- */

/** What orderById says an owner may reconcile on an approved order:
 *  "abandoned" when its buyer can no longer buy, "over_limit" when the
 *  active buyer paid more than the approved limit. */
export type OrderRecovery = "abandoned" | "over_limit" | null;

/** Any event, or what a settle box is saving, while it waits on the server. */
export type BusyAction = OrderEvent | "reconcile" | "correct" | "outcome";

type Freshness = {
  _id: string;
  status: OrderStatus;
  buyerId?: string;
  history: readonly unknown[];
};

/** Recovery from the fresh orderById read, applied only when it describes
 *  the very order on screen: same id, still approved, same buyer, same
 *  history. Any disagreement means one side is stale, so nothing applies. */
export function freshRecovery(
  shown: Freshness | null | undefined,
  fresh: (Freshness & { recovery?: OrderRecovery }) | null | undefined,
): OrderRecovery {
  if (!shown || !fresh || fresh._id !== shown._id) return null;
  if (shown.status !== "approved" || fresh.status !== "approved") return null;
  if (fresh.buyerId !== shown.buyerId || fresh.history.length !== shown.history.length) return null;
  return fresh.recovery ?? null;
}

export type ReconcileOutcome = "not_placed" | "paid";

export type ReconcileDraft = {
  confirmed: boolean;
  outcome: ReconcileOutcome | null;
  orderNumber: string;
  total: string;
};

export const EMPTY_RECONCILE: ReconcileDraft = {
  confirmed: false,
  outcome: null,
  orderNumber: "",
  total: "",
};

export type ReconcileResolution =
  | { kind: "not_placed"; confirmed: true }
  | { kind: "paid"; confirmed: true; orderNumber: string; totalCents: number };

/** An abandoned checkout closes only once someone confirmed nothing was
 *  placed, or records a real receipt (overages flagged, never refused below
 *  the hard cap). An over-limit one only takes a paid receipt that really is
 *  over the limit: closing it or handing it on stays with its buyer. */
export function validateReconcile(
  draft: ReconcileDraft,
  recovery: Exclude<OrderRecovery, null>,
  maxCents: number,
): { ok: true; resolution: ReconcileResolution; overage: boolean } | { ok: false; error: string } {
  if (!draft.confirmed)
    return { ok: false, error: "Check with the buyer or the store what happened, then tick the box." };
  const outcome = recovery === "over_limit" ? "paid" : draft.outcome;
  if (!outcome) return { ok: false, error: "Pick what happened." };
  if (outcome === "not_placed")
    return { ok: true, resolution: { kind: "not_placed", confirmed: true }, overage: false };

  const orderNumber = draft.orderNumber.trim();
  if (!orderNumber) return { ok: false, error: "Add the order number from the store's receipt." };
  if (orderNumber.length > ORDER_LIMITS.orderNumber)
    return { ok: false, error: `Order numbers stop at ${ORDER_LIMITS.orderNumber} characters.` };
  const totalCents = parseDollars(draft.total);
  if (totalCents === null)
    return { ok: false, error: "Enter the total that was paid, like 249.99." };
  if (totalCents > ORDER_LIMITS.maxCents)
    return { ok: false, error: `That's over the ${formatCents(ORDER_LIMITS.maxCents)} most any order can record.` };
  if (recovery === "over_limit" && totalCents <= maxCents)
    return {
      ok: false,
      error: `That's within the ${formatCents(maxCents)} limit, so the buyer records it with the usual form.`,
    };
  return {
    ok: true,
    resolution: { kind: "paid", confirmed: true, orderNumber, totalCents },
    overage: totalCents > maxCents,
  };
}
