// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";
import { renderToStaticMarkup } from "react-dom/server";

import {
  afterRefusal,
  NO_EDITS,
  recordedOn,
  typeOver,
  validateCorrection,
  type TypedCorrection,
} from "./correction";
import { OrderDetail } from "./order-detail";
import type { OrderStatus, Viewer } from "./order-model";
import { OrderRow } from "./order-row";
import type { PurchaseOrder } from "./use-orders";

/* What a correction promises: it sends only what was typed over, holds new
   values to the rules they were recorded under, and leaves the old value in
   the history for everyone to read. */

const approver: Viewer = { userId: "user_boss", canApprove: true };
const requester: Viewer = { userId: "user_sam", canApprove: false };

const RECEIPT = { orderNumber: "WM-5582", totalCents: 4_125 };
const TRACKING = { carrier: "UPS", trackingNumber: "1Z999" };

function order(status: OrderStatus, extra: Partial<PurchaseOrder> = {}): PurchaseOrder {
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
    history: [
      { at: 1_766_000_000_000, by: "Sam Rivera", status: "requested" },
      { at: 1_766_000_100_000, by: "Dana Boss", status: "approved" },
      { at: 1_766_000_200_000, by: "Dana Boss", status: "ordered" },
    ],
    ...extra,
  } as unknown as PurchaseOrder;
}

function detail(shown: PurchaseOrder, viewer: Viewer): string {
  return renderToStaticMarkup(
    <OrderDetail
      order={shown}
      viewer={viewer}
      busy={null}
      onEvent={async () => true}
      onCorrect={async () => true}
    />,
  );
}

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

describe("a correction", () => {
  const seen = { ...RECEIPT, ...TRACKING };
  const check = (live: typeof RECEIPT, typed: TypedCorrection) =>
    validateCorrection(live, { typed, seen: live });

  test("sends only what was typed over, next to the value it replaces", () => {
    expect(check(seen, { orderNumber: " WM-55821 " })).toEqual({
      ok: true,
      changes: { orderNumber: { from: "WM-5582", to: "WM-55821" } },
    });
    expect(check(seen, { totalCents: "$412.50", trackingNumber: "1Z999AA1" })).toEqual({
      ok: true,
      changes: {
        totalCents: { from: 4_125, to: 41_250 },
        trackingNumber: { from: "1Z999", to: "1Z999AA1" },
      },
    });
  });

  test("a receipt without tracking can be fixed on its own", () => {
    expect(check(RECEIPT, { totalCents: "0" })).toEqual({
      ok: true,
      changes: { totalCents: { from: 4_125, to: 0 } },
    });
  });

  test("nothing typed, or the same value typed back, saves nothing", () => {
    for (const typed of [{}, { orderNumber: "WM-5582" }, { totalCents: "$41.25", carrier: "UPS " }]) {
      expect(check(seen, typed)).toEqual({
        ok: false,
        error: "Nothing to save yet. Change what's wrong first.",
      });
    }
  });

  test("a new value follows the rules it was recorded under", () => {
    for (const typed of [
      { orderNumber: " " },
      { orderNumber: "9".repeat(97) },
      { totalCents: "" },
      { totalCents: "1,25" },
      { totalCents: "1000000.01" },
      { carrier: "" },
      { carrier: "x".repeat(61) },
      { trackingNumber: " " },
      { trackingNumber: "1".repeat(101) },
    ]) {
      expect(check(seen, typed).ok).toBe(false);
    }
  });

  test("a total over the approved limit goes to the server, which knows who may save it", () => {
    expect(check(seen, { totalCents: "450.01" }).ok).toBe(true);
  });

  test("keeps naming the value someone was looking at when it changes under them", () => {
    let edits = typeOver(NO_EDITS, seen, "orderNumber", "WM-99999");
    const live = { ...seen, orderNumber: "WM-55821", totalCents: 5_000 };
    edits = typeOver(edits, live, "orderNumber", "WM-99998");
    expect(validateCorrection(live, edits)).toEqual({
      ok: true,
      changes: { orderNumber: { from: "WM-5582", to: "WM-99998" } },
    });
  });

  test("only a refusal that says the order changed moves on to the newer value", () => {
    const edits = typeOver(NO_EDITS, seen, "orderNumber", "WM-99999");
    const live = { ...seen, orderNumber: "WM-55821" };
    const send = (code: string) =>
      validateCorrection(live, afterRefusal(edits, live, new ConvexError({ code, message: "No." })));
    expect(send("OVER_LIMIT")).toEqual({
      ok: true,
      changes: { orderNumber: { from: "WM-5582", to: "WM-99999" } },
    });
    expect(send("ORDER_CHANGED")).toEqual({
      ok: true,
      changes: { orderNumber: { from: "WM-55821", to: "WM-99999" } },
    });
  });

  test("the old value typed back over someone else's newer one still counts as a change", () => {
    const edits = typeOver(typeOver(NO_EDITS, seen, "totalCents", "4"), seen, "totalCents", "41.25");
    expect(validateCorrection(seen, edits).ok).toBe(false);
    expect(validateCorrection({ ...seen, totalCents: 40_000 }, edits)).toEqual({
      ok: true,
      changes: { totalCents: { from: 4_125, to: 4_125 } },
    });
  });

  test("saving again after a refusal leaves alone what was changed and put back", () => {
    const refused = new ConvexError({ code: "ORDER_CHANGED", message: "No." });
    const again = (field: "orderNumber" | "totalCents", other: string, back: string, live: typeof seen) => {
      let edits = typeOver(NO_EDITS, seen, field, other);
      edits = typeOver(edits, seen, field, back);
      edits = typeOver(edits, seen, "trackingNumber", "1Z999AA1");
      return afterRefusal(edits, live, refused);
    };
    const onlyTracking = { ok: true, changes: { trackingNumber: { from: "1Z999", to: "1Z999AA1" } } };

    const renumbered = { ...seen, orderNumber: "WM-55821" };
    const edits = again("orderNumber", "WM-5582x", "WM-5582 ", renumbered);
    expect(validateCorrection(renumbered, edits)).toEqual(onlyTracking);
    const repriced = { ...seen, totalCents: 41_250 };
    for (const back of ["41.25", "$41.25", " 41.25 "]) {
      expect(validateCorrection(repriced, again("totalCents", "4", back, repriced))).toEqual(onlyTracking);
    }

    expect(validateCorrection(renumbered, typeOver(edits, renumbered, "orderNumber", "WM-5582"))).toMatchObject({
      changes: { orderNumber: { from: "WM-55821", to: "WM-5582" } },
    });
  });

  test("tracking that arrives while the form is open can be fixed in the same save", () => {
    let edits = typeOver(NO_EDITS, RECEIPT, "orderNumber", "WM-55821");
    edits = typeOver(edits, seen, "trackingNumber", "1Z999AA1");
    expect(validateCorrection(seen, edits)).toEqual({
      ok: true,
      changes: {
        orderNumber: { from: "WM-5582", to: "WM-55821" },
        trackingNumber: { from: "1Z999", to: "1Z999AA1" },
      },
    });
  });
});

describe("the correction form", () => {
  test("approvers can open it on anything with a receipt, filled with what the order says", () => {
    const ordered = detail(order("ordered", RECEIPT), approver);
    expect(text(ordered)).toContain("Wrong order number or total?");
    expect(ordered).toContain('value="WM-5582"');
    expect(ordered).toContain('value="41.25"');
    for (const status of ["shipped", "delivered"] as const) {
      const html = detail(order(status, { ...RECEIPT, ...TRACKING }), approver);
      expect(text(html)).toContain("Wrong order number, total or tracking?");
      expect(html).toContain('value="UPS"');
      expect(html).toContain('value="1Z999"');
    }
  });

  test("nobody else sees it, and neither does an order with no receipt", () => {
    expect(text(detail(order("shipped", { ...RECEIPT, ...TRACKING }), requester))).not.toContain("Wrong order");
    for (const status of ["requested", "approved", "declined", "cancelled"] as const) {
      expect(text(detail(order(status), approver))).not.toContain("Wrong order");
    }
  });

  test("reads the four recorded fields and nothing else", () => {
    expect(recordedOn(order("shipped", { ...RECEIPT, ...TRACKING }))).toEqual({ ...RECEIPT, ...TRACKING });
  });
});

describe("a corrected order's history", () => {
  const corrected = order("delivered", {
    orderNumber: "WM-55821",
    totalCents: 41_250,
    history: [
      ...order("ordered").history,
      {
        at: 1_766_000_300_000,
        by: "Olive Owner",
        status: "ordered",
        corrected: {
          orderNumber: { from: "WM-5582", to: "WM-55821" },
          totalCents: { from: 4_125, to: 41_250 },
        },
        byUserId: "user_olive",
      },
      { at: 1_766_000_400_000, by: "Dana Boss", status: "delivered" },
    ],
  });

  test("everyone reads who changed what, from which value to which", () => {
    for (const viewer of [approver, requester]) {
      const shown = text(detail(corrected, viewer));
      expect(shown).toContain("Corrected by Olive Owner");
      expect(shown).toContain("Store order number changed from WM-5582 to WM-55821");
      expect(shown).toContain("Total paid changed from $41.25 to $412.50");
      expect(shown).not.toContain("Ordered by Olive Owner");
      expect(shown).not.toContain("user_olive");
    }
  });

  test("a correction doesn't make an old delivery look new in the list", () => {
    const delivered = { at: 1_766_000_250_000, by: "Dana Boss", status: "delivered" as const };
    const fixed = {
      ...delivered,
      at: 1_768_000_000_000,
      corrected: { orderNumber: { from: "WM-5582", to: "WM-55821" } },
    };
    const row = (history: PurchaseOrder["history"]) =>
      text(
        renderToStaticMarkup(
          <OrderRow
            order={{ ...order("delivered", { ...RECEIPT, history }), buyerGone: false, abandoned: false }}
            now={1_768_000_010_000}
            onOpen={() => {}}
          />,
        ),
      );
    const before = [...order("ordered").history, delivered];
    expect(row([...before, fixed])).toBe(row(before));
  });

  test("the copy has no em dashes", () => {
    expect(detail(corrected, approver)).not.toContain("\u2014");
  });
});
