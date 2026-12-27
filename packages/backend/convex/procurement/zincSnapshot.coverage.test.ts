import { describe, expect, test } from "vitest";

import { toSnapshot, zincOrderWireSchema } from "./zincSnapshot";

const TIME = "2026-12-24T07:18:46";

function snapshot(change: object = {}) {
  return toSnapshot(
    zincOrderWireSchema.parse({
      id: "zinc-order-1",
      status: "order_placed",
      items: [],
      created_at: TIME,
      updated_at: TIME,
      ...change,
    }),
  );
}

const parcel = (change: object = {}) => ({ carrier: "UPS", tracking_number: "TEST-1", ...change });

test.each([
  ["pending", "queued", false],
  ["in_progress", "placing", false],
  ["order_placed", "placed", true],
  ["order_failed", "failed", true],
  ["cancelled", "cancelled", true],
  ["cancelled_by_retailer", "cancelled_by_retailer", true],
  ["on_hold", "unknown", false],
])("Zinc's %s reads as %s, finished: %s", (zincStatus, status, terminal) => {
  expect(snapshot({ status: zincStatus })).toMatchObject({ zincStatus, status, terminal });
});

describe("delivery", () => {
  test.each([
    ["awaiting_tracking", []],
    ["in_transit", ["in_transit"]],
    ["in_transit", [null]],
    ["partially_delivered", ["delivered", "in_transit"]],
    ["delivered", ["delivered", "delivered"]],
    ["exception", ["delivered", "undeliverable"]],
  ])("is %s for parcels %j", (delivery, statuses) => {
    expect(snapshot({ tracking_numbers: statuses.map((status) => parcel({ status })) }).delivery).toBe(delivery);
  });

  test("is none until the order is placed, even with a parcel on file", () => {
    const early = snapshot({ status: "in_progress", tracking_numbers: [parcel({ status: "delivered" })] });
    expect(early.delivery).toBe("none");
  });
});

test("a placed order keeps the store's order numbers, its items and when each parcel is due", () => {
  const items = [{ id: "item-1", url: "https://zinc.com/shop/products/test-success", quantity: 2, status: "shipped" }];
  const order = snapshot({
    items,
    merchant_order_ids: ["STORE-1", "STORE-2"],
    tracking_numbers: [parcel({ estimated_delivery_date: "2026-12-28" })],
  });
  expect(order).toMatchObject({
    items,
    merchantOrderIds: ["STORE-1", "STORE-2"],
    shipments: [{ estimatedDelivery: "2026-12-28" }],
  });
});

test("a parcel with no news yet has empty details, not missing ones", () => {
  expect(snapshot({ tracking_numbers: [parcel()] }).shipments).toEqual([
    {
      carrier: "ups",
      trackingNumber: "TEST-1",
      status: null,
      estimatedDelivery: null,
      lastEventAt: null,
      lastEventMessage: null,
    },
  ]);
});

test("a long carrier message is cut to 200 characters", () => {
  const checkpoints = [{ checkpoint_time: TIME, status: "in_transit", message: "m".repeat(300) }];
  const [shipment] = snapshot({ tracking_numbers: [parcel({ checkpoints })] }).shipments;
  expect(shipment.lastEventMessage).toBe("m".repeat(200));
});

test.each([TIME, `${TIME}Z`])("the time %s is reported as UTC", (sent) => {
  expect(snapshot({ created_at: sent, updated_at: sent, status_checked_at: sent })).toMatchObject({
    createdAt: `${TIME}Z`,
    updatedAt: `${TIME}Z`,
    checkedAt: `${TIME}Z`,
  });
});

test.each([
  [`${TIME}+02:00`, "2026-12-24T05:18:46Z"],
  [`${TIME}-0500`, "2026-12-24T12:18:46Z"],
])("the time %s still means %s", (sent, moment) => {
  expect(Date.parse(snapshot({ created_at: sent }).createdAt)).toBe(Date.parse(moment));
});

test("an order Zinc hasn't checked or priced says so with null", () => {
  expect(snapshot()).toMatchObject({ checkedAt: null, totalCents: null, failure: null });
});

test("a failed order never repeats Zinc's own wording", () => {
  for (const job_result of [null, { error_type: "Card ending 0000 was declined" }]) {
    expect(snapshot({ status: "order_failed", job_result }).failure).toEqual({
      code: "unknown",
      message: "Zinc couldn't place this test order.",
    });
  }
});
