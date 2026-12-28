// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { OrderDetail } from "./order-detail";
import { matchesFilter, ORDER_STATUSES, type OrderStatus, type Viewer } from "./order-model";
import { OUTCOME_TOASTS, outcomesFrom, statusSteps, stepName } from "./outcome";
import type { PurchaseOrder } from "./use-orders";

/* What closing a bought order promises: every ending can be said and taken
   back, only by the people who mark deliveries, and the history never blames
   them for what the store or the carrier did. */

const approver: Viewer = { userId: "user_boss", canApprove: true };
const requester: Viewer = { userId: "user_sam", canApprove: false };

type Step = PurchaseOrder["history"][number];
const step = (status: OrderStatus, by = "Dana Boss", extra: Partial<Step> = {}): Step => ({
  at: 1_766_000_000_000,
  by,
  status,
  ...extra,
});
const BOUGHT = [step("requested", "Sam Rivera"), step("approved"), step("ordered")];

function order(status: OrderStatus, history: Step[], receipt = true): PurchaseOrder {
  return {
    _id: "order_1",
    _creationTime: 1_766_000_000_000,
    workspaceId: "ws_1",
    requestKey: "po_testkey1",
    requestedBy: "user_sam",
    requesterName: "Sam Rivera",
    buyerId: "user_boss",
    url: "https://www.homedepot.com/p/317191212",
    title: "Hammer drill",
    quantity: 1,
    maxCents: 45_000,
    shipTo: "Store 12",
    status,
    history,
    ...(receipt ? { orderNumber: "WM-5582", totalCents: 4_125 } : {}),
  } as unknown as PurchaseOrder;
}

function detail(shown: PurchaseOrder, viewer: Viewer): string {
  return renderToStaticMarkup(
    <OrderDetail
      order={shown}
      viewer={viewer}
      busy={null}
      onEvent={async () => true}
      onOutcome={async () => true}
    />,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
}

const ENDINGS = ["delivered", "cancelled", "lost", "refunded"] as const;

describe("how a bought order ended", () => {
  test("one on its way can be closed three ways, next to its own button for arriving", () => {
    for (const status of ["ordered", "shipped"] as const) {
      expect(outcomesFrom(status).map(({ value }) => value)).toEqual(["cancelled", "lost", "refunded"]);
      const shown = detail(order(status, BOUGHT), approver);
      expect(shown).toContain("Cancelled, lost or refunded?");
      expect(shown).toMatch(/Already delivered|Mark delivered/);
    }
  });

  test("a closed one can change to every other ending, or go back in progress", () => {
    for (const status of ENDINGS) {
      expect(matchesFilter(status, "closed")).toBe(true);
      expect(outcomesFrom(status).map(({ value }) => value).sort()).toEqual(
        [...ENDINGS, "in_progress"].filter((value) => value !== status).sort(),
      );
      const shown = detail(order(status, [...BOUGHT, step(status)]), approver);
      expect(shown).toContain("Status wrong or out of date?");
      for (const { value, label } of outcomesFrom(status)) {
        expect(shown).toContain(label);
        expect(OUTCOME_TOASTS[value]).toBeTruthy();
      }
    }
  });

  test("nobody else gets the choice, and neither does a request nobody bought", () => {
    for (const status of ["ordered", "shipped", ...ENDINGS] as const) {
      expect(detail(order(status, [...BOUGHT, step(status)]), requester)).not.toContain("What happened");
      expect(detail(order(status, BOUGHT), requester)).not.toMatch(/lost or refunded\?|out of date\?/);
    }
    for (const status of ["requested", "approved", "declined", "cancelled"] as const) {
      const never = order(status, [step("requested", "Sam Rivera"), step(status)], false);
      expect(detail(never, approver)).not.toMatch(/lost or refunded\?|out of date\?/);
    }
  });

  test("says plainly that the store isn't told", () => {
    expect(detail(order("shipped", BOUGHT), approver)).toContain(
      "This only changes your team's record. Cancellations and refunds still happen with the store.",
    );
  });
});

describe("the history of a closed order", () => {
  const names = (history: Step[]) => history.map((_, index) => stepName(history, index));

  test("says who marked it, not who lost it", () => {
    const history = [...BOUGHT, step("shipped"), step("lost"), step("refunded"), step("cancelled"), step("delivered")];
    expect(names(history).slice(3)).toEqual(["Shipped", "Marked lost", "Marked refunded", "Marked cancelled", "Delivered"]);
    expect(detail(order("delivered", history), requester)).toContain("Marked lost by Dana Boss");
  });

  test("says who asked, not that they are waiting", () => {
    expect(names(BOUGHT)).toEqual(["Requested", "Approved", "Ordered"]);
  });

  test("a request cancelled before anyone bought it was cancelled by that person", () => {
    expect(names([step("requested"), step("cancelled")])).toEqual(["Requested", "Cancelled"]);
    expect(names([step("requested"), step("approved"), step("cancelled", "Olive Owner", { reconciled: true })]).at(-1))
      .toBe("Cancelled");
  });

  test("going back in progress reads as reopened, also after a correction", () => {
    const corrected = { orderNumber: { from: "WM-5582", to: "WM-55821" } };
    expect(names([...BOUGHT, step("shipped"), step("lost"), step("shipped")]).slice(-2)).toEqual(["Marked lost", "Reopened"]);
    expect(names([...BOUGHT, step("cancelled"), step("cancelled", "Olive Owner", { corrected }), step("ordered")]).slice(-3))
      .toEqual(["Marked cancelled", "Corrected", "Reopened"]);
    expect(names([...BOUGHT, step("ordered", "Olive Owner", { corrected }), step("shipped")]).slice(-2))
      .toEqual(["Corrected", "Shipped"]);
  });

  test("a corrected receipt isn't a change of status", () => {
    const corrected = { orderNumber: { from: "WM-5582", to: "WM-55821" } };
    expect(statusSteps([...BOUGHT, step("ordered", "Olive Owner", { corrected }), step("lost")])).toBe(4);
  });

  test("every status still has a name of its own", () => {
    for (const status of ORDER_STATUSES) expect(stepName([step(status)], 0)).toBeTruthy();
  });
});
