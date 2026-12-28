import { ConvexError, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../membership/guard";
import { PERMISSIONS, roleAtLeast, type Role } from "../membership/permissions";
import type { corrections, orderOutcome, transitionEvent } from "./tables";

type Order = Doc<"purchaseOrders">;
type Event = Infer<typeof transitionEvent>;
type Corrections = Infer<typeof corrections>;

/** The most any order can ask for or record: $1,000,000.00. */
export const MAX_CENTS = 100_000_000;

const transitions = {
  approve: { from: ["requested"], to: "approved" },
  decline: { from: ["requested"], to: "declined" },
  cancel: { from: ["requested", "approved"], to: "cancelled" },
  record: { from: ["approved"], to: "ordered" },
  ship: { from: ["ordered"], to: "shipped" },
  deliver: { from: ["ordered", "shipped"], to: "delivered" },
} satisfies Record<Event, { from: Order["status"][]; to: Order["status"] }>;

/** Still waiting for approval, being bought or on its way. */
export function isOpen({ status }: Order): boolean {
  return status === "requested" || status === "approved" || status === "ordered" || status === "shipped";
}

export function nextStatus(
  order: Order,
  event: Event,
  actor: { userId: string; role: Role },
) {
  const selfCancel =
    event === "cancel" &&
    order.status === "requested" &&
    order.requestedBy === actor.userId;
  if (!roleAtLeast(actor.role, PERMISSIONS.orders[selfCancel ? "cancelOwnRequest" : event]))
    throw new ConvexError("Only a workspace owner or admin can do that.");
  if (order.status === "approved" && actor.userId !== order.buyerId) {
    throw new ConvexError(
      "Only the person who approved this request can complete or cancel checkout.",
    );
  }
  const step = transitions[event];
  if (!step.from.some((s) => s === order.status))
    throw new ConvexError(
      "Order status changed. Check its history before continuing.",
    );
  return step.to;
}

/** The status an outcome means for this order. A request that was declined or
 *  cancelled before anyone bought it has none, so it stays closed. */
export function outcomeStatus(order: Order, outcome: Infer<typeof orderOutcome>): Order["status"] {
  if (order.orderNumber === undefined)
    throw appError("NOT_BOUGHT", "Nobody has recorded buying this, so there's nothing to change here.");
  if (outcome !== "in_progress") return outcome;
  return order.trackingNumber === undefined ? "ordered" : "shipped";
}

/** The rule each receipt and tracking field holds to, recorded or corrected. */
export const recorded = {
  orderNumber: (value?: string) => text(value, "vendor order number", 96),
  carrier: (value?: string) => text(value, "carrier", 60),
  trackingNumber: (value?: string) => text(value, "tracking number", 100),
};

function replaced<T extends string | number>(
  current: T | undefined,
  change: { from: T; to: T } | undefined,
  rule: (value: T) => T,
) {
  if (!change) return undefined;
  const to = rule(change.to);
  if (to === current) return undefined;
  if (change.from !== current) {
    throw appError(
      "ORDER_CHANGED",
      "Someone changed these details while you were editing. Check what the order says now, then save again.",
    );
  }
  return { from: change.from, to };
}

/** What a correction really changes, or null when the order already says so.
 *  Each change names the value it replaces, so a form opened before someone
 *  else's fix can't undo it, and a field nobody recorded can't be corrected. */
export function correctionOf(order: Order, changes: Corrections): Corrections | null {
  const real = {
    orderNumber: replaced(order.orderNumber, changes.orderNumber, recorded.orderNumber),
    totalCents: replaced(order.totalCents, changes.totalCents, (value) => cents(value, MAX_CENTS, 0)),
    carrier: replaced(order.carrier, changes.carrier, recorded.carrier),
    trackingNumber: replaced(order.trackingNumber, changes.trackingNumber, recorded.trackingNumber),
  };
  return Object.values(real).some(Boolean) ? real : null;
}

export function text(value: string | undefined, field: string, max: number) {
  const result = value?.trim();
  if (
    !result ||
    result.length > max ||
    /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u.test(result)
  ) {
    throw new ConvexError(`Enter a valid ${field} (up to ${max} characters).`);
  }
  return result;
}
export function cents(value: number | undefined, max: number, min: 0 | 1 = 1) {
  if (
    value === undefined ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new ConvexError(
      `Enter an amount between $${(min / 100).toFixed(2)} and $${(max / 100).toFixed(2)}.`,
    );
  }
  return value;
}
