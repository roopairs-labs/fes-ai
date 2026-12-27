/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
const { listOrders, manualReceipt, orderById, overview, reconcile, request, transition } = api.procurement;

const SEEDED_AT = Date.UTC(2026, 11, 1, 9);
const MINUTE = 60_000;
const ACTED_AT = SEEDED_AT + MINUTE;

const TEAM = [
  ["olivia", "owner"],
  ["adam", "admin"],
  ["mia", "member"],
  ["max", "member"],
] as const;

const RECEIPT_AND_SHIPMENT = {
  orderNumber: "W-1",
  totalCents: 100,
  carrier: "UPS",
  trackingNumber: "1Z-TEST",
};

type OrderFields = Omit<Doc<"purchaseOrders">, "_id" | "_creationTime">;

async function setup() {
  const t = convexTest(schema, modules);
  const { workspaceId, elsewhere } = await t.run(async (ctx) => {
    const workspace = (name: string, ownerUserId: string) =>
      ctx.db.insert("workspaces", { name, ownerUserId, createdAt: SEEDED_AT });
    const seat = (workspaceId: Id<"workspaces">, userId: string, role: Doc<"memberships">["role"]) =>
      ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.test`,
        role,
        status: "active",
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
    const workspaceId = await workspace("North Kitchens", "olivia");
    const elsewhere = await workspace("South Kitchens", "carla");
    for (const [userId, role] of TEAM) await seat(workspaceId, userId, role);
    await seat(elsewhere, "carla", "owner");
    return { workspaceId, elsewhere };
  });
  const as = (subject: string) =>
    t.withIdentity({
      subject,
      issuer: "https://orders.test",
      tokenIdentifier: `https://orders.test|${subject}`,
    });
  const draft = {
    workspaceId,
    requestKey: "order-key-0001",
    title: "Battery",
    url: "https://www.homedepot.com/p/battery/123456789",
    quantity: 2,
    maxCents: 30_000,
    shipTo: "Warehouse",
  };
  const read = async (id: Id<"purchaseOrders">) => (await t.run((ctx) => ctx.db.get(id)))!;
  const seedOrder = (fields: Partial<OrderFields> = {}) =>
    t.run((ctx) =>
      ctx.db.insert("purchaseOrders", {
        ...draft,
        requestedBy: "mia",
        requesterName: "Mia",
        status: "requested",
        history: [{ at: SEEDED_AT, by: "Mia", status: "requested" }],
        ...fields,
      }),
    );
  const firstPage = async (subject: string, numItems = 25) =>
    await as(subject).query(listOrders, { workspaceId, paginationOpts: { numItems, cursor: null } });
  return { t, workspaceId, elsewhere, as, draft, read, seedOrder, firstPage };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SEEDED_AT);
});
afterEach(() => vi.useRealTimers());

describe("requesting an order", () => {
  test("stores the cleaned-up details as a pending request from that person", async () => {
    const { as, draft, read, workspaceId } = await setup();
    vi.setSystemTime(ACTED_AT);
    const id = await as("mia").mutation(request, {
      ...draft,
      title: "  Battery  ",
      url: "http://homedepot.com/p/battery/123456789?tracking=1#reviews",
      shipTo: "  Warehouse  ",
      po: "  PO-77  ",
    });
    const { _id, _creationTime, ...stored } = await read(id);
    expect(stored).toEqual({
      workspaceId,
      requestKey: "order-key-0001",
      requestedBy: "mia",
      requesterName: "mia@example.test",
      title: "Battery",
      url: "https://www.homedepot.com/p/battery/123456789",
      quantity: 2,
      maxCents: 30_000,
      shipTo: "Warehouse",
      po: "PO-77",
      status: "requested",
      history: [{ at: ACTED_AT, by: "mia@example.test", status: "requested" }],
    });
  });

  test("a blank PO number is left off", async () => {
    const { as, draft, read } = await setup();
    const id = await as("mia").mutation(request, { ...draft, po: "   " });
    expect(await read(id)).not.toHaveProperty("po");
  });

  test("accepts every field at its limit", async () => {
    const { as, draft, read } = await setup();
    const smallest = { requestKey: "k".repeat(8), quantity: 1, maxCents: 1 };
    const largest = {
      requestKey: "k".repeat(72),
      quantity: 999,
      maxCents: 100_000_000,
      title: "t".repeat(160),
      shipTo: "s".repeat(240),
      po: "p".repeat(80),
    };
    const longestLink = `${draft.url}?`.padEnd(2048, "x");
    for (const limits of [smallest, largest]) {
      const id = await as("mia").mutation(request, { ...draft, ...limits, url: longestLink });
      expect(await read(id)).toMatchObject({ ...limits, url: draft.url });
    }
  });

  test.each([
    ["a request key under 8 characters", { requestKey: "k".repeat(7) }, /request identifier/],
    ["a request key over 72 characters", { requestKey: "k".repeat(73) }, /request identifier/],
    ["a request key with a space", { requestKey: "order key 0001" }, /request identifier/],
    ["more than 999 items", { quantity: 1000 }, /quantity from 1 to 999/],
    ["a limit over $1,000,000", { maxCents: 100_000_001 }, /between \$0\.01 and/],
    ["a product name over 160 characters", { title: "t".repeat(161) }, /product name \(up to 160/],
    ["a destination over 240 characters", { shipTo: "s".repeat(241) }, /destination \(up to 240/],
    ["a PO number over 80 characters", { po: "p".repeat(81) }, /PO number \(up to 80/],
    ["text that reverses its own direction", { title: "Battery \u202Egnp.exe" }, /product name/],
    ["a line break in the product name", { title: "Battery\nApproved" }, /product name/],
    ["a store it can't order from", { url: "https://example.test/p/123456789" }, /Home Depot, Lowe's, Amazon or Grainger/],
  ])("refuses %s and stores nothing", async (_label, change, message) => {
    const { as, draft, firstPage } = await setup();
    await expect(as("mia").mutation(request, { ...draft, ...change })).rejects.toThrow(message);
    expect((await firstPage("mia")).page).toEqual([]);
  });

  test("the same request key from two people makes two requests", async () => {
    const { as, draft, read } = await setup();
    const first = await as("mia").mutation(request, draft);
    const second = await as("max").mutation(request, draft);
    expect(second).not.toBe(first);
    expect((await read(second)).requestedBy).toBe("max");
  });

  test.each([
    ["their seat name when the account name is blank", { account: " ", seat: "Mia Lopez" }, "Mia Lopez"],
    ["their seat email when both names are blank", { account: " ", seat: " " }, "mia@example.test"],
    ["Team member when nothing names them", { email: "" }, "Team member"],
    ["the first 100 characters of a long account name", { account: "N".repeat(140) }, "N".repeat(100)],
    ["the first 100 characters of a long seat name", { account: " ", seat: "S".repeat(140) }, "S".repeat(100)],
  ])("labels the requester with %s", async (_label, names: { account?: string; seat?: string; email?: string }, shown) => {
    const { t, as, draft, read } = await setup();
    await t.run(async (ctx) => {
      if (names.account !== undefined) {
        await ctx.db.insert("clerkUsers", {
          subject: "mia",
          primaryEmailVerified: false,
          name: names.account,
          eventAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
        });
      }
      const seat = await ctx.db
        .query("memberships")
        .withIndex("by_user", (q) => q.eq("userId", "mia"))
        .unique();
      await ctx.db.patch(seat!._id, { name: names.seat, email: names.email ?? seat!.email });
    });
    const order = await read(await as("mia").mutation(request, draft));
    expect(order.requesterName).toBe(shown);
    expect(order.history[0].by).toBe(shown);
  });
});

describe("reading orders", () => {
  test("only owners and admins are told they can approve", async () => {
    const { as } = await setup();
    const canApprove = await Promise.all(
      ["olivia", "adam", "mia"].map(async (subject) => (await as(subject).query(overview, {})).canApprove),
    );
    expect(canApprove).toEqual([true, true, false]);
  });

  test.each([
    [Number.NaN, 100],
    [Number.POSITIVE_INFINITY, 100],
    [2.9, 2],
    [-5, 1],
  ])("a page asked to hold %d orders holds %d", async (numItems, held) => {
    const { seedOrder, firstPage } = await setup();
    for (let i = 0; i < 101; i++) await seedOrder({ requestKey: `seeded-${i}` });
    const { page, isDone } = await firstPage("mia", numItems);
    expect([page.length, isDone]).toEqual([held, false]);
  });

  test("a receipt lookup only takes a key the order form could have made", async () => {
    const { as, workspaceId } = await setup();
    const lookup = (requestKey: string) =>
      as("mia").query(manualReceipt, { workspaceId, expectedActorUserId: "mia", requestKey });
    for (const key of ["order-key-0001", "po_1234", `po_${"k".repeat(70)}`, "po_12 34"]) {
      await expect(lookup(key)).rejects.toThrow(/request identifier/);
    }
    for (const key of ["po_12345", `po_${"k".repeat(69)}`]) expect(await lookup(key)).toBeNull();
  });
});

test("a screen still open on another workspace can't read or change an order", async () => {
  const { as, read, seedOrder, elsewhere } = await setup();
  const id = await seedOrder();
  const before = await read(id);
  expect(await as("mia").query(orderById, { workspaceId: elsewhere, id })).toBeNull();
  await expect(as("adam").mutation(transition, { workspaceId: elsewhere, id, event: "approve" })).rejects.toThrow(
    /not found/,
  );
  expect(await read(id)).toEqual(before);
});

describe("moving an order along", () => {
  test("declining closes the request without assigning a buyer", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder();
    const before = await read(id);
    vi.setSystemTime(ACTED_AT);
    await as("adam").mutation(transition, { workspaceId, id, event: "decline" });
    expect(await read(id)).toEqual({
      ...before,
      status: "declined",
      history: [...before.history, { at: ACTED_AT, by: "adam@example.test", status: "declined" }],
    });
  });

  test("approving makes the approver the buyer and drops any receipt sent with it", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder();
    const before = await read(id);
    vi.setSystemTime(ACTED_AT);
    await as("adam").mutation(transition, { workspaceId, id, event: "approve", ...RECEIPT_AND_SHIPMENT });
    expect(await read(id)).toEqual({
      ...before,
      status: "approved",
      buyerId: "adam",
      history: [...before.history, { at: ACTED_AT, by: "adam@example.test", status: "approved" }],
    });
  });

  test("the receipt and shipment are saved trimmed, with who did each step and when", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder();
    const target = { workspaceId, id };
    const steps = [
      ["adam", { event: "approve" }],
      ["adam", { event: "record", orderNumber: "  W-100  ", totalCents: 25_000 }],
      ["olivia", { event: "ship", carrier: "  UPS  ", trackingNumber: "  1Z-TEST  " }],
      ["adam", { event: "deliver" }],
    ] as const;
    for (const [subject, step] of steps) {
      vi.advanceTimersByTime(MINUTE);
      await as(subject).mutation(transition, { ...target, ...step });
    }
    expect(await read(id)).toMatchObject({
      status: "delivered",
      buyerId: "adam",
      orderNumber: "W-100",
      totalCents: 25_000,
      carrier: "UPS",
      trackingNumber: "1Z-TEST",
      history: [
        { at: SEEDED_AT, by: "Mia", status: "requested" },
        { at: SEEDED_AT + MINUTE, by: "adam@example.test", status: "approved" },
        { at: SEEDED_AT + 2 * MINUTE, by: "adam@example.test", status: "ordered" },
        { at: SEEDED_AT + 3 * MINUTE, by: "olivia@example.test", status: "shipped" },
        { at: SEEDED_AT + 4 * MINUTE, by: "adam@example.test", status: "delivered" },
      ],
    });
  });

  test("an order collected at the store is delivered without a shipment", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder({ status: "ordered", buyerId: "adam" });
    await as("olivia").mutation(transition, { workspaceId, id, event: "deliver" });
    expect((await read(id)).status).toBe("delivered");
  });

  test.each([
    ["no carrier", { trackingNumber: "1Z-TEST" }, /carrier/],
    ["no tracking number", { carrier: "UPS" }, /tracking number/],
    ["a carrier over 60 characters", { carrier: "c".repeat(61), trackingNumber: "1Z-TEST" }, /carrier \(up to 60/],
    ["a tracking number over 100 characters", { carrier: "UPS", trackingNumber: "t".repeat(101) }, /number \(up to 100/],
  ])("a shipment with %s is refused and the order is untouched", async (_label, shipment, message) => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder({ status: "ordered", buyerId: "adam" });
    const before = await read(id);
    await expect(
      as("adam").mutation(transition, { workspaceId, id, event: "ship", ...shipment }),
    ).rejects.toThrow(message);
    expect(await read(id)).toEqual(before);
  });

  test.each([
    ["a total over the approved limit", { orderNumber: "W-1", totalCents: 30_001 }, /between \$0\.00 and \$300\.00/],
    ["an order number over 96 characters", { orderNumber: "W".repeat(97), totalCents: 100 }, /order number \(up to 96/],
  ])("a receipt with %s is refused, says the limit and saves nothing", async (_label, receipt, message) => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder({ status: "approved", buyerId: "adam" });
    const before = await read(id);
    await expect(as("adam").mutation(transition, { workspaceId, id, event: "record", ...receipt })).rejects.toThrow(
      message,
    );
    expect(await read(id)).toEqual(before);
  });

  test("a receipt takes a 96 character order number and a total right at the limit", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder({ status: "approved", buyerId: "adam" });
    const receipt = { orderNumber: "W".repeat(96), totalCents: 30_000 };
    await as("adam").mutation(transition, { workspaceId, id, event: "record", ...receipt });
    expect(await read(id)).toMatchObject({ status: "ordered", ...receipt });
  });

  test("an admin can cancel someone's pending request; another member cannot", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder();
    const cancel = { workspaceId, id, event: "cancel" } as const;
    await expect(as("max").mutation(transition, cancel)).rejects.toThrow(/owner or admin/);
    expect((await read(id)).status).toBe("requested");
    await as("adam").mutation(transition, cancel);
    expect((await read(id)).status).toBe("cancelled");
  });

  test("an admin who lost the role can't cancel a checkout they approved for themselves", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder({ status: "approved", requestedBy: "mia", buyerId: "mia" });
    const before = await read(id);
    await expect(as("mia").mutation(transition, { workspaceId, id, event: "cancel" })).rejects.toThrow(
      /owner or admin/,
    );
    expect(await read(id)).toEqual(before);
  });

  test.each([
    ["requested", "record"],
    ["approved", "decline"],
    ["approved", "ship"],
    ["declined", "approve"],
    ["cancelled", "approve"],
    ["delivered", "deliver"],
  ] as const)("an order that is %s refuses %s and stays as it was", async (status, event) => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder({ status, buyerId: "adam" });
    const before = await read(id);
    await expect(
      as("adam").mutation(transition, { workspaceId, id, event, ...RECEIPT_AND_SHIPMENT }),
    ).rejects.toThrow(/status changed/i);
    expect(await read(id)).toEqual(before);
  });
});

describe("recovering a checkout", () => {
  test("an approved order with no recorded buyer is abandoned, and the owner can close it", async () => {
    const { as, read, seedOrder, firstPage, workspaceId } = await setup();
    const orphan = await seedOrder({ status: "approved" });
    const owned = await seedOrder({ status: "approved", buyerId: "adam", requestKey: "order-key-0002" });
    const flags = (await firstPage("olivia")).page.map((order) => [order._id, order.abandoned]);
    expect(Object.fromEntries(flags)).toEqual({ [orphan]: true, [owned]: false });
    expect((await as("olivia").query(orderById, { workspaceId, id: orphan }))?.recovery).toBe("abandoned");

    const before = await read(orphan);
    vi.setSystemTime(ACTED_AT);
    await as("olivia").mutation(reconcile, {
      workspaceId,
      id: orphan,
      resolution: { kind: "not_placed", confirmed: true },
    });
    expect(await read(orphan)).toEqual({
      ...before,
      status: "cancelled",
      history: [
        ...before.history,
        {
          at: ACTED_AT,
          by: "olivia@example.test",
          status: "cancelled",
          reconciled: true,
          reconciledBy: "olivia",
        },
      ],
    });
  });

  test("an owner can't settle another company's checkout by naming their own workspace", async () => {
    const { as, read, seedOrder, elsewhere } = await setup();
    const id = await seedOrder({ status: "approved" });
    const before = await read(id);
    await expect(
      as("carla").mutation(reconcile, {
        workspaceId: elsewhere,
        id,
        resolution: { kind: "not_placed", confirmed: true },
      }),
    ).rejects.toThrow(/not found/);
    expect(await read(id)).toEqual(before);
  });

  test("a recovered receipt takes an order number of up to 96 characters and a $1,000,000 total", async () => {
    const { as, read, seedOrder, workspaceId } = await setup();
    const id = await seedOrder({ status: "approved" });
    const settle = (orderNumber: string) =>
      as("olivia").mutation(reconcile, {
        workspaceId,
        id,
        resolution: { kind: "paid", confirmed: true, orderNumber, totalCents: 100_000_000 },
      });
    await expect(settle("W".repeat(97))).rejects.toThrow(/order number \(up to 96/);
    await settle("W".repeat(96));
    expect(await read(id)).toMatchObject({
      status: "ordered",
      orderNumber: "W".repeat(96),
      totalCents: 100_000_000,
    });
  });
});
