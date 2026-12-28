/* How a bought order ended, as plain data like order-model.ts. Any ending can
   change later: lost packages turn up, and people close the wrong order. */

import type { api } from "@whirl/backend/convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import type { OrderStatus } from "./order-model";
import { STATUS_META } from "./status-pill";
import type { PurchaseOrder } from "./use-orders";

export type Outcome = FunctionArgs<typeof api.procurement.setOutcome>["outcome"];

const OUTCOMES: { value: Outcome; label: string }[] = [
  { value: "delivered", label: "It arrived" },
  { value: "cancelled", label: "The store cancelled it" },
  { value: "lost", label: "It got lost on the way" },
  { value: "refunded", label: "The store refunded it" },
  { value: "in_progress", label: "It's still coming" },
];

export const OUTCOME_TOASTS: Record<Outcome, string> = {
  delivered: "Marked delivered.",
  cancelled: "Marked cancelled.",
  lost: "Marked lost.",
  refunded: "Marked refunded.",
  in_progress: "Back in progress.",
};

export function onItsWay(status: OrderStatus): boolean {
  return status === "ordered" || status === "shipped";
}

/** What someone can say about a bought order from here. One that's on its way
 *  has its own button for arriving. */
export function outcomesFrom(status: OrderStatus) {
  return OUTCOMES.filter(({ value }) =>
    onItsWay(status) ? value !== "delivered" && value !== "in_progress" : value !== status,
  );
}

/** How many times an order's status has changed. A correction isn't a change. */
export function statusSteps(history: PurchaseOrder["history"]): number {
  return history.filter((step) => !step.corrected).length;
}

/** What a history step says someone did. The store cancels and refunds, and
 *  carriers lose things, so those read "Marked lost", not "Lost by Dana". */
export function stepName(history: PurchaseOrder["history"], index: number): string {
  const { status, corrected } = history[index];
  if (corrected) return "Corrected";
  if (status === "requested") return "Requested";
  const before = history.slice(0, index).filter((step) => !step.corrected);
  const bought = before.some((step) => step.status === "ordered");
  if (bought && (status === "cancelled" || status === "lost" || status === "refunded")) return `Marked ${status}`;
  if (bought && onItsWay(status) && !onItsWay(before.at(-1)!.status)) return "Reopened";
  return STATUS_META[status].short;
}
