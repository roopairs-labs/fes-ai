import { ConvexError, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { transitionEvent } from "./tables";

type Order = Doc<"purchaseOrders">;
type Event = Infer<typeof transitionEvent>;
const transitions = {
  approve: { from: ["requested"], to: "approved" },
  decline: { from: ["requested"], to: "declined" },
  cancel: { from: ["requested", "approved"], to: "cancelled" },
  record: { from: ["approved"], to: "ordered" },
  ship: { from: ["ordered"], to: "shipped" },
  deliver: { from: ["ordered", "shipped"], to: "delivered" },
} satisfies Record<Event, { from: Order["status"][]; to: Order["status"] }>;

export function nextStatus(
  order: Order,
  event: Event,
  actor: { userId: string; canApprove: boolean },
) {
  const selfCancel =
    event === "cancel" &&
    order.status === "requested" &&
    order.requestedBy === actor.userId;
  if (!actor.canApprove && !selfCancel)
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
