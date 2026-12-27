/* Fixing a typo in what was recorded, as plain data like order-model.ts. A
   correction carries only the fields that really change, each with the value
   it replaces, so the server can refuse one that is out of date. */

import { orderChanged } from "./order-errors";
import { formatCents, ORDER_LIMITS, parseDollars, validateRecord, validateShip } from "./order-model";
import type { PurchaseOrder } from "./use-orders";

export type Corrections = NonNullable<PurchaseOrder["history"][number]["corrected"]>;
export type CorrectionField = keyof Corrections;

/** The receipt and tracking an order has on record. */
export type Recorded = Pick<PurchaseOrder, CorrectionField>;

/** Only the fields someone typed in, as typed. */
export type TypedCorrection = Partial<Record<CorrectionField, string>>;

/** The form so far: what was typed, and what each of those fields said when
 *  the typing began. */
export type CorrectionEdits = { typed: TypedCorrection; seen: Recorded };

export const NO_EDITS: CorrectionEdits = { typed: {}, seen: {} };

export const CORRECTION_LABELS: Record<CorrectionField, string> = {
  orderNumber: "Store order number",
  totalCents: "Total paid",
  carrier: "Carrier",
  trackingNumber: "Tracking number",
};

export function recordedOn({ orderNumber, totalCents, carrier, trackingNumber }: Recorded): Recorded {
  return { orderNumber, totalCents, carrier, trackingNumber };
}

/** A recorded value the way a person would type it. */
export function asTyped(recorded: Recorded, field: CorrectionField): string {
  const value = recorded[field];
  if (value === undefined) return "";
  return typeof value === "number" ? (value / 100).toFixed(2) : value;
}

export function typeOver(
  edits: CorrectionEdits,
  live: Recorded,
  field: CorrectionField,
  value: string,
): CorrectionEdits {
  const seen = field in edits.seen ? edits.seen : { ...edits.seen, [field]: live[field] };
  return { typed: { ...edits.typed, [field]: value }, seen };
}

/** True when a field says again what it said before someone typed in it. */
function putBack(before: Recorded, field: CorrectionField, value: string): boolean {
  const was = asTyped(before, field);
  return field === "totalCents" ? parseDollars(value) === parseDollars(was) : value.trim() === was;
}

/** What the form holds after a refusal. "Someone changed these details" moves
 *  it on to what the order says now, so saving again replaces that on purpose.
 *  A field that was put back was never meant to change, so it follows the
 *  order again. After any other refusal the next save still names the values
 *  that were on screen, so it can't replace a newer fix nobody was told
 *  about. */
export function afterRefusal(edits: CorrectionEdits, live: Recorded, error: unknown): CorrectionEdits {
  if (!orderChanged(error)) return edits;
  const typed = Object.entries(edits.typed) as [CorrectionField, string][];
  return typed
    .filter(([field, value]) => !putBack(edits.seen, field, value))
    .reduce((next, [field, value]) => typeOver(next, live, field, value), NO_EDITS);
}

function change<T>(from: T | undefined, to: T | undefined, now: T | undefined) {
  return from === undefined || to === undefined || to === now ? undefined : { from, to };
}

/** What to send for these edits, held to the rules the fields were recorded
 *  under. A total over the approved limit goes through: only the server knows
 *  whether this person may save one. */
export function validateCorrection(
  live: Recorded,
  { typed, seen: typedOver }: CorrectionEdits,
): { ok: true; changes: Corrections } | { ok: false; error: string } {
  const seen = { ...live, ...typedOver };
  const field = (name: CorrectionField) => typed[name] ?? asTyped(seen, name);
  const total = parseDollars(field("totalCents"));
  if (total !== null && total > ORDER_LIMITS.maxCents)
    return { ok: false, error: `That's over the ${formatCents(ORDER_LIMITS.maxCents)} most any order can record.` };
  const receipt = validateRecord(
    { orderNumber: field("orderNumber"), total: field("totalCents") },
    ORDER_LIMITS.maxCents,
  );
  if (!receipt.ok) return receipt;
  const shipment = seen.trackingNumber === undefined
    ? null
    : validateShip({ carrier: field("carrier"), trackingNumber: field("trackingNumber") });
  if (shipment && !shipment.ok) return shipment;

  const changes: Corrections = {
    orderNumber: change(seen.orderNumber, receipt.orderNumber, live.orderNumber),
    totalCents: change(seen.totalCents, receipt.totalCents, live.totalCents),
    carrier: change(seen.carrier, shipment?.carrier, live.carrier),
    trackingNumber: change(seen.trackingNumber, shipment?.trackingNumber, live.trackingNumber),
  };
  if (!Object.values(changes).some(Boolean))
    return { ok: false, error: "Nothing to save yet. Change what's wrong first." };
  return { ok: true, changes };
}

/** One line per corrected field, for the history. */
export function describeCorrection(corrected: Corrections) {
  const { orderNumber, totalCents, carrier, trackingNumber } = corrected;
  const total = totalCents && { from: formatCents(totalCents.from), to: formatCents(totalCents.to) };
  const lines = { orderNumber, totalCents: total, carrier, trackingNumber };
  return (Object.keys(CORRECTION_LABELS) as CorrectionField[]).flatMap((field) => {
    const line = lines[field];
    return line ? [{ field, label: CORRECTION_LABELS[field], ...line }] : [];
  });
}
