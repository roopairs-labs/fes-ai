/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "../_generated/api";
import schema from "../schema";
import { readCatalog } from "./catalog";

const modules = import.meta.glob("/convex/**/*.ts");
function user(subject: string) {
  return {
    subject,
    name: subject,
    email: `${subject}@example.test`,
    emailVerified: true,
    issuer: "https://beta.test",
    tokenIdentifier: `https://beta.test|${subject}`,
  };
}
async function fixture() {
  const t = convexTest(schema, modules);
  const { workspaceId, elsewhere, seat } = await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      ownerUserId: "alice",
      name: "North",
      createdAt: now,
    });
    const elsewhere = await ctx.db.insert("workspaces", {
      ownerUserId: "chris",
      name: "South",
      createdAt: now,
    });
    const add = async (
      userId: string,
      role: "owner" | "member" | "admin",
      workspace = workspaceId,
    ) =>
      ctx.db.insert("memberships", {
        workspaceId: workspace,
        userId,
        email: user(userId).email,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    // The reconciling owner's name comes from the Clerk webhook mirror,
    // never the token's name claim (convex-standard R9).
    await ctx.db.insert("clerkUsers", {
      subject: "alice",
      primaryEmail: user("alice").email,
      primaryEmailVerified: true,
      name: "alice",
      eventAt: now,
      updatedAt: now,
    });
    await add("alice", "owner");
    await add("chris", "owner", elsewhere);
    await add("devon", "admin");
    const seat = await add("bob", "member");
    return { workspaceId, elsewhere, seat };
  });
  const args = {
    workspaceId,
    title: "Battery",
    url: "https://www.homedepot.com/p/battery/123456789?tracking=removed",
    shipTo: "Warehouse",
    quantity: 2,
    maxCents: 30000,
    requestKey: "beta-order-0001",
  };
  return {
    t,
    seat,
    workspaceId,
    elsewhere,
    args,
    alice: t.withIdentity(user("alice")),
    bob: t.withIdentity(user("bob")),
    chris: t.withIdentity(user("chris")),
    devon: t.withIdentity(user("devon")),
  };
}
const { request, transition, overview, listOrders, chatReceipt } = api.procurement;
const CHAT_KEY = `chat_${"a".repeat(64)}`;
async function orders(client: Awaited<ReturnType<typeof fixture>>["bob"]) {
  const { workspaceId } = await client.query(overview, {});
  return (
    await client.query(listOrders, {
      workspaceId,
      paginationOpts: { numItems: 25, cursor: null },
    })
  ).page;
}
describe("team procurement", () => {
  test("a page never returns more than 100 orders, however many a caller asks for", async () => {
    const { workspaceId, bob, args } = await fixture();
    for (let i = 0; i < 101; i++) await bob.mutation(request, { ...args, requestKey: `bulk-order-${i}` });
    for (const numItems of [1000, 101]) {
      const page = await bob.query(listOrders, { workspaceId, paginationOpts: { numItems, cursor: null } });
      expect([numItems, page.page.length, page.isDone]).toEqual([numItems, 100, false]);
    }
    const one = await bob.query(listOrders, { workspaceId, paginationOpts: { numItems: 0, cursor: null } });
    expect(one.page.length).toBeLessThanOrEqual(1);
  });

  test("asking for one status finds an old request behind any number of newer orders", async () => {
    const { alice, bob, chris, elsewhere, args, workspaceId } = await fixture();
    const old = await bob.mutation(request, { ...args, requestKey: "old-waiting" });
    for (let i = 0; i < 30; i++) {
      const id = await bob.mutation(request, { ...args, requestKey: `newer-order-${i}` });
      await alice.mutation(transition, { workspaceId, id, event: i % 2 ? "approve" : "decline" });
    }
    const recent = await bob.mutation(request, { ...args, requestKey: "new-waiting" });
    const paginationOpts = { numItems: 25, cursor: null };
    const newest = await alice.query(listOrders, { workspaceId, paginationOpts });
    expect(newest.page.map((order) => order._id)).not.toContain(old);
    const waiting = async () => await alice.query(listOrders, { workspaceId, status: "requested", paginationOpts });
    const first = await waiting();
    expect(first.page.map((order) => order._id)).toEqual([recent, old]);
    expect(first.isDone).toBe(true);

    // A decision takes it off the list right away.
    await alice.mutation(transition, { workspaceId, id: old, event: "approve" });
    expect((await waiting()).page.map((order) => order._id)).toEqual([recent]);

    // Another company sees neither, and a page stays capped whatever is asked for.
    expect((await chris.query(listOrders, { workspaceId: elsewhere, status: "requested", paginationOpts })).page).toEqual([]);
    await expect(chris.query(listOrders, { workspaceId, status: "requested", paginationOpts })).rejects.toThrow();
    for (let i = 0; i < 100; i++) await bob.mutation(request, { ...args, requestKey: `bulk-waiting-${i}` });
    const bulk = await alice.query(listOrders, { workspaceId, status: "requested", paginationOpts: { numItems: 1000, cursor: null } });
    expect([bulk.page.length, bulk.isDone]).toEqual([100, false]);
  });

  test("receipt links resolve only for current team members, even off the first page", async () => {
    const { t, seat, workspaceId, elsewhere, alice, bob, chris, args } = await fixture();
    const id = await bob.mutation(request, args);
    await bob.mutation(request, { ...args, requestKey: "next-order" });
    const first = await alice.query(listOrders, {
      workspaceId, paginationOpts: { numItems: 1, cursor: null },
    });
    expect(first.page[0]._id).not.toEqual(id);
    const read = api.procurement.orderById;
    expect((await alice.query(read, { workspaceId, id }))?._id).toBe(id);
    expect(await alice.query(read, { workspaceId, id: "bad" })).toBeNull();
    expect(await alice.query(read, { workspaceId, id: workspaceId })).toBeNull();
    for (const ws of [workspaceId, elsewhere]) {
      expect(await chris.query(read, { workspaceId: ws, id })).toBeNull();
    }
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));
    await expect(bob.query(read, { workspaceId, id })).rejects.toThrow();
    await expect(t.query(read, { workspaceId, id })).rejects.toThrow();
  });
  test("a chat card finds its latest request, and asking again after it closed files a new one", async () => {
    const { alice, bob, workspaceId, args } = await fixture();
    const lookup = { workspaceId, expectedActorUserId: "bob", requestKey: CHAT_KEY };
    const find = () => bob.query(chatReceipt, lookup);
    expect(await find()).toBeNull();

    const first = await bob.mutation(request, { ...args, requestKey: CHAT_KEY });
    const { title, quantity, maxCents, shipTo } = args;
    expect(await find()).toEqual({
      id: first, status: "requested", buyerGone: false, askAgainKey: `${CHAT_KEY}_02`,
      title, quantity, maxCents, shipTo, url: "https://www.homedepot.com/p/battery/123456789",
    });
    await alice.mutation(transition, { workspaceId, id: first, event: "decline" });
    expect(await find()).toMatchObject({ id: first, status: "declined" });

    const again = { ...args, requestKey: `${CHAT_KEY}_02`, quantity: 1, po: "PO-7" };
    const second = await bob.mutation(request, again);
    expect(second).not.toBe(first);
    expect(await bob.mutation(request, again)).toBe(second);
    expect(await find()).toMatchObject({
      id: second, status: "requested", quantity: 1, po: "PO-7", askAgainKey: `${CHAT_KEY}_03`,
    });
    expect((await orders(bob)).map((order) => order._id)).toEqual([second, first]);
  });

  test("the tenth and later requests from one message are still the latest", async () => {
    const { alice, bob, workspaceId, args } = await fixture();
    const find = () => bob.query(chatReceipt, { workspaceId, expectedActorUserId: "bob", requestKey: CHAT_KEY });
    let requestKey = CHAT_KEY;
    for (let i = 0; i < 11; i++) {
      const id = await bob.mutation(request, { ...args, requestKey });
      await alice.mutation(transition, { workspaceId, id, event: "decline" });
      const latest = await find();
      expect(latest?.id).toBe(id);
      requestKey = latest!.askAgainKey;
    }
    expect(requestKey).toBe(`${CHAT_KEY}_12`);
  });

  test("a chat card shows the request that's still open, and can't ask for more until it closes", async () => {
    const { t, alice, bob, workspaceId, args } = await fixture();
    const find = () => bob.query(chatReceipt, { workspaceId, expectedActorUserId: "bob", requestKey: CHAT_KEY });
    const ask = (requestKey: string) => bob.mutation(request, { ...args, requestKey });
    const stillOpen = { data: { code: "STILL_OPEN" } };
    const first = await ask(CHAT_KEY);
    await expect(ask(`${CHAT_KEY}_02`)).rejects.toMatchObject(stillOpen);
    await alice.mutation(transition, { workspaceId, id: first, event: "decline" });
    const second = await ask(`${CHAT_KEY}_02`);
    await alice.mutation(transition, { workspaceId, id: second, event: "decline" });

    // An order closed too early opens again: a lost package turns up.
    await t.run((ctx) => ctx.db.patch(first, { status: "shipped" }));
    expect(await find()).toMatchObject({ id: first, status: "shipped" });
    await expect(ask(`${CHAT_KEY}_03`)).rejects.toMatchObject(stillOpen);
    expect((await orders(bob)).map((order) => order._id)).toEqual([second, first]);
    await t.run((ctx) => ctx.db.patch(first, { status: "delivered" }));
    expect(await find()).toMatchObject({ id: second, status: "declined", askAgainKey: `${CHAT_KEY}_03` });
    expect(await ask(`${CHAT_KEY}_03`)).toBeTruthy();
  });

  test("a chat card says when the buyer is gone, until an owner settles it", async () => {
    const { alice, bob, devon, workspaceId, args } = await fixture();
    const find = () => bob.query(chatReceipt, { workspaceId, expectedActorUserId: "bob", requestKey: CHAT_KEY });
    const id = await bob.mutation(request, { ...args, requestKey: CHAT_KEY });
    await devon.mutation(transition, { workspaceId, id, event: "approve" });
    expect(await find()).toMatchObject({ status: "approved", buyerGone: false });

    const { membershipId } = (await alice.query(api.membership.members.list, {})).find((row) => row.userId === "devon")!;
    await alice.mutation(api.membership.members.remove, { membershipId });
    expect(await find()).toMatchObject({ status: "approved", buyerGone: true });

    await alice.mutation(api.procurement.reconcile, { workspaceId, id, resolution: { kind: "not_placed", confirmed: true } });
    expect(await find()).toMatchObject({ status: "cancelled", buyerGone: false });
  });

  test("a chat card never finds someone else's request, or another message's", async () => {
    const { t, seat, workspaceId, elsewhere, alice, bob, chris, args } = await fixture();
    await bob.mutation(request, { ...args, requestKey: CHAT_KEY });
    const bobs = { workspaceId, expectedActorUserId: "bob", requestKey: CHAT_KEY };
    for (const last of ["9", "b"])
      expect(await bob.query(chatReceipt, { ...bobs, requestKey: CHAT_KEY.slice(0, -1) + last })).toBeNull();
    expect(await alice.query(chatReceipt, { ...bobs, expectedActorUserId: "alice" })).toBeNull();
    expect(await chris.query(chatReceipt, { ...bobs, workspaceId: elsewhere, expectedActorUserId: "chris" })).toBeNull();
    const refused = (code: string) => ({ data: { code } });
    await expect(chris.query(chatReceipt, { ...bobs, expectedActorUserId: "chris" }))
      .rejects.toMatchObject(refused("WORKSPACE_CHANGED"));
    for (const requestKey of ["chat_", `${CHAT_KEY}_02`, "po_test_receipt_1"])
      await expect(bob.query(chatReceipt, { ...bobs, requestKey })).rejects.toMatchObject(refused("INVALID_REQUEST_KEY"));
    await expect(alice.query(chatReceipt, bobs)).rejects.toThrow(/account changed/);
    await expect(t.query(chatReceipt, bobs)).rejects.toThrow();
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));
    await expect(bob.query(chatReceipt, bobs)).rejects.toThrow();
  });

  test("a reload finds only this account’s manual receipt on this team", async () => {
    const { alice, bob, chris, workspaceId, elsewhere, args, t, seat } = await fixture();
    const lookup = api.procurement.manualReceipt;
    const key = "po_test_receipt_1";
    const probe = { workspaceId, expectedActorUserId: "bob", requestKey: key };
    expect(await bob.query(lookup, probe)).toBeNull();
    const id = await bob.mutation(request, { ...args, requestKey: key });
    expect(await bob.query(lookup, probe)).toBe(id);
    expect(await alice.query(lookup, { ...probe, expectedActorUserId: "alice" })).toBeNull();
    expect(await chris.query(lookup, { ...probe, workspaceId: elsewhere, expectedActorUserId: "chris" })).toBeNull();
    await expect(alice.query(lookup, probe)).rejects.toThrow(/account changed/);
    await expect(bob.query(lookup, { ...probe, workspaceId: elsewhere })).rejects.toThrow(/Workspace changed/);
    await expect(t.query(lookup, probe)).rejects.toThrow();
    await alice.mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: workspaceId, expectedActorUserId: "alice", targetUserId: "bob",
      targetMembershipId: seat, module: "orders", enabled: false,
    });
    await expect(bob.query(lookup, probe)).rejects.toThrow(/turned off/);
  });
  test("a retry cannot duplicate or silently change a request", async () => {
    const { bob, args } = await fixture();
    const id = await bob.mutation(request, args);
    expect(await bob.mutation(request, args)).toEqual(id);
    const alias = { ...args, url: "https://homedepot.com/p/123456789" };
    expect(await bob.mutation(request, alias)).toEqual(id);
    for (const change of [
      { url: "https://lowes.com/pd/123456789" },
      { url: "https://homedepot.com/p/123456780" },
      { shipTo: "Other warehouse" },
      { maxCents: 50000 },
      { title: "Another item" },
      { po: "another-po" },
    ]) {
      await expect(bob.mutation(request, { ...alias, ...change })).rejects.toThrow(/different details/);
    }
    await expect(
      bob.mutation(request, { ...args, quantity: 3 }),
    ).rejects.toThrow();
    const data = { orders: await orders(bob) };
    expect(data.orders).toHaveLength(1);
    expect(data.orders[0].url).not.toContain("?");
  });
  test("separate workspaces, logged out, unapproved and removed users", async () => {
    const { t, seat, workspaceId, elsewhere, args, bob, chris } =
      await fixture();
    const id = await bob.mutation(request, args);
    expect(await orders(chris)).toHaveLength(0);
    for (const ws of [workspaceId, elsewhere])
      await expect(
        chris.mutation(transition, { workspaceId: ws, id, event: "approve" }),
      ).rejects.toThrow();
    await expect(chris.mutation(request, args)).rejects.toThrow();
    await t.run(async (ctx) => ctx.db.patch(seat, { status: "removed" }));
    for (const client of [t, t.withIdentity(user("stranger")), bob]) {
      await expect(client.query(overview, {})).rejects.toThrow();
      await expect(client.mutation(request, args)).rejects.toThrow();
      await expect(
        client.mutation(transition, { workspaceId, id, event: "cancel" }),
      ).rejects.toThrow();
    }
  });
  test("approving never places an order; receipts and tracking require authorized transitions", async () => {
    const { workspaceId, args, alice, devon, bob } = await fixture();
    const id = await bob.mutation(request, args);
    const target = { workspaceId, id };
    await expect(
      bob.mutation(transition, { ...target, event: "approve" }),
    ).rejects.toThrow();
    await expect(
      alice.mutation(transition, { ...target, event: "deliver" }),
    ).rejects.toThrow();
    await devon.mutation(transition, { ...target, event: "approve" });
    expect((await orders(bob))[0].status).toBe("approved");
    await expect(
      bob.mutation(transition, { ...target, event: "cancel" }),
    ).rejects.toThrow();
    await expect(
      devon.mutation(transition, { ...target, event: "approve" }),
    ).rejects.toThrow();
    await expect(
      devon.mutation(transition, {
        ...target,
        event: "record",
        orderNumber: "A",
        totalCents: 30001,
      }),
    ).rejects.toThrow();
    await expect(
      alice.mutation(transition, {
        ...target,
        event: "record",
        orderNumber: "A",
        totalCents: 20000,
      }),
    ).rejects.toThrow();
    await expect(
      alice.mutation(transition, { ...target, event: "cancel" }),
    ).rejects.toThrow();
    await devon.mutation(transition, {
      ...target,
      event: "record",
      orderNumber: "A",
      totalCents: 20000,
    });
    await alice.mutation(transition, {
      ...target,
      event: "ship",
      carrier: "UPS",
      trackingNumber: "ABC",
    });
    await devon.mutation(transition, { ...target, event: "deliver" });
    const order = (await orders(bob))[0];
    expect(order.history.map((e) => e.status)).toEqual([
      "requested",
      "approved",
      "ordered",
      "shipped",
      "delivered",
    ]);
    expect(order.trackingNumber).toEqual("ABC");
  });
  test("older approvals remain reachable and a foreign workspace cursor cannot choose another company", async () => {
    const { bob, chris, args, workspaceId } = await fixture();
    const first = await bob.mutation(request, {
      ...args,
      shipTo: "Front door\nUnit 12",
    });
    await bob.mutation(request, { ...args, requestKey: "order-002" });
    const page1 = {
      workspaceId,
      paginationOpts: { numItems: 1, cursor: null },
    };
    const page = await bob.query(listOrders, page1);
    expect(page.isDone).toBe(false);
    const next = {
      workspaceId,
      paginationOpts: { numItems: 1, cursor: page.continueCursor },
    };
    expect((await bob.query(listOrders, next)).page[0]).toMatchObject({
      _id: first,
      shipTo: "Front door Unit 12",
    });
    await expect(chris.query(listOrders, next)).rejects.toThrow();
  });
  test("rejects untrusted links, invalid quantities and non-integer money", async () => {
    const { bob, args } = await fixture();
    for (const input of [
      { url: "https://www.homedepot.com.example.test/p/123456789" },
      { maxCents: 0.5 },
      { quantity: 0 },
      { quantity: 1.2 },
    ])
      await expect(
        bob.mutation(request, { ...args, ...input }),
      ).rejects.toThrow();
  });
  test("catalog only links to canonical product pages for the chosen store", () => {
    const item = {
      url: "https://www.amazon.com/dp/B012345678?tag=abc",
      title: "Battery",
      price_cents: 599,
    };
    const raw =
      "data: " +
      JSON.stringify({
        result: {
          structuredContent: {
            results: [item, item, { ...item, url: "https://example.com" }],
          },
        },
      });
    expect(readCatalog(raw, "amazon")).toEqual([
      {
        title: "Battery",
        priceCents: 599,
        url: "https://www.amazon.com/dp/B012345678",
      },
    ]);
    expect(readCatalog(raw, "lowes")).toEqual([]);
  });
});

describe("manual checkout reconciliation", () => {
  const { reconcile, orderById } = api.procurement;
  const unpaid = { kind: "not_placed", confirmed: true } as const;
  const paid = { kind: "paid", confirmed: true, orderNumber: "From receipt", totalCents: 30000 } as const;
  test.each(["remove", "demote"])("%s: owner reconciles once without changing the buyer", async (change) => {
    const { alice, bob, devon, chris, workspaceId, args } = await fixture();
    const id = await bob.mutation(request, args);
    const target = { workspaceId, id };
    await devon.mutation(transition, { ...target, event: "approve" });
    const seat = (await alice.query(api.membership.members.list, {})).find((row) => row.userId === "devon")!;
    const membershipId = seat.membershipId;
    if (change === "remove") await alice.mutation(api.membership.members.remove, { membershipId });
    else await alice.mutation(api.membership.members.setRole, { membershipId, role: "member" });
    expect((await alice.query(orderById, target))?.recovery).toBe("abandoned");
    expect((await bob.query(orderById, target))?.recovery).toBeNull();
    for (const other of [devon, chris, bob]) {
      await expect(other.mutation(reconcile, { ...target, resolution: paid })).rejects.toThrow();
    }
    const resolution = change === "remove" ? paid : unpaid;
    await alice.mutation(reconcile, { ...target, resolution });
    await expect(alice.mutation(reconcile, { ...target, resolution })).rejects.toThrow();
    const order = await bob.query(orderById, target);
    expect(order?.status).toBe(change === "remove" ? "ordered" : "cancelled");
    expect(order?.buyerId).toBe("devon");
    expect(order?.history.at(-1)).toMatchObject({ by: "alice", reconciled: true });
    expect(order?.recovery).toBeNull();
  });
  test.each(["remove", "demote"])("%s: the whole team reads that the buyer is gone, and only an owner can settle it", async (change) => {
    const { alice, bob, devon, chris, workspaceId, args } = await fixture();
    const id = await bob.mutation(request, args);
    const target = { workspaceId, id };
    const seenBy = async (client: typeof alice) => {
      const [row] = await orders(client);
      const order = (await client.query(orderById, target))!;
      return { list: [row.buyerGone, row.abandoned], order: [order.buyerGone, order.recovery] };
    };
    expect(await seenBy(bob)).toEqual({ list: [false, false], order: [false, null] });
    await devon.mutation(transition, { ...target, event: "approve" });
    expect(await seenBy(bob)).toEqual({ list: [false, false], order: [false, null] });
    expect(await seenBy(alice)).toEqual({ list: [false, false], order: [false, "over_limit"] });

    const { membershipId } = (await alice.query(api.membership.members.list, {})).find((row) => row.userId === "devon")!;
    if (change === "remove") await alice.mutation(api.membership.members.remove, { membershipId });
    else await alice.mutation(api.membership.members.setRole, { membershipId, role: "member" });
    expect(await seenBy(alice)).toEqual({ list: [true, true], order: [true, "abandoned"] });
    for (const teammate of change === "remove" ? [bob] : [bob, devon])
      expect(await seenBy(teammate)).toEqual({ list: [true, false], order: [true, null] });
    expect(await chris.query(orderById, target)).toBeNull();

    await alice.mutation(reconcile, { ...target, resolution: unpaid });
    expect(await seenBy(bob)).toEqual({ list: [false, false], order: [false, null] });
  });
  test("only owners see abandoned checkouts flagged in the list, never another team's or an active buyer's", async () => {
    const { t, alice, bob, chris, devon, workspaceId, elsewhere, args } = await fixture();
    const erin = t.withIdentity(user("erin"));
    await t.run((ctx) => ctx.db.insert("memberships", {
      workspaceId, userId: "erin", email: user("erin").email, role: "admin",
      status: "active", createdAt: Date.now(), updatedAt: Date.now(),
    }));
    const [first, second, mine, waiting] = await Promise.all(
      ["devon-a-0001", "devon-b-0001", "alice-c-0001", "waiting-0001"].map((requestKey) =>
        bob.mutation(request, { ...args, requestKey }),
      ),
    );
    for (const id of [first, second]) await devon.mutation(transition, { workspaceId, id, event: "approve" });
    await alice.mutation(transition, { workspaceId, id: mine, event: "approve" });
    const flagged = async (client: typeof alice) =>
      (await orders(client)).filter((row) => row.abandoned).map((row) => row._id).sort();
    expect(await flagged(alice)).toEqual([]);

    // Devon's only active seat moves to another company: his North approvals stall.
    const seat = (await alice.query(api.membership.members.list, {})).find((row) => row.userId === "devon")!;
    await alice.mutation(api.membership.members.remove, { membershipId: seat.membershipId });
    await t.run((ctx) => ctx.db.insert("memberships", {
      workspaceId: elsewhere, userId: "devon", email: user("devon").email, role: "admin",
      status: "active", createdAt: Date.now(), updatedAt: Date.now(),
    }));
    expect(await flagged(alice)).toEqual([first, second].sort());
    for (const id of [first, second]) {
      expect((await alice.query(orderById, { workspaceId, id }))?.recovery).toBe("abandoned");
    }
    // An active buyer's order is only eligible for the overage exception; the list says nothing.
    expect((await alice.query(orderById, { workspaceId, id: mine }))?.recovery).toBe("over_limit");
    expect((await orders(alice)).find((row) => row._id === waiting)?.abandoned).toBe(false);

    for (const other of [bob, erin]) expect(await flagged(other)).toEqual([]);
    expect(await orders(chris)).toEqual([]);
    expect(await orders(devon)).toEqual([]);
    await expect(chris.query(listOrders, {
      workspaceId, paginationOpts: { numItems: 25, cursor: null },
    })).rejects.toThrow();

    await alice.mutation(reconcile, { workspaceId, id: first, resolution: unpaid });
    expect(await flagged(alice)).toEqual([second]);
  });
  test("active buyer stays exclusive; only a confirmed overage can be logged as an exception", async () => {
    const { alice, bob, devon, workspaceId, args } = await fixture();
    const id = await bob.mutation(request, args);
    const target = { id, workspaceId };
    await devon.mutation(transition, { ...target, event: "approve" });
    expect((await alice.query(orderById, target))?.recovery).toBe("over_limit");
    expect((await devon.query(orderById, target))?.recovery).toBeNull();
    const extra = { ...paid, totalCents: 30001 };
    for (const resolution of [unpaid, paid, { ...extra, orderNumber: " " }, { ...extra, totalCents: 30000.1 }, { ...extra, totalCents: 100000001 }]) {
      await expect(alice.mutation(reconcile, { ...target, resolution })).rejects.toThrow();
    }
    await expect(devon.mutation(reconcile, { ...target, resolution: extra })).rejects.toThrow();
    await expect(alice.mutation(reconcile, { ...target, resolution: { ...extra, confirmed: false as never } })).rejects.toThrow();
    await alice.mutation(reconcile, { ...target, resolution: extra });
    expect(await bob.query(orderById, target)).toMatchObject({ status: "ordered", maxCents: 30000, totalCents: 30001, buyerId: "devon" });
    await expect(devon.mutation(transition, { ...target, event: "cancel" })).rejects.toThrow();
  });
});

test("plain Clerk sessions show who requested and who owns checkout", async () => {
  const { t, workspaceId, seat, args } = await fixture();
  await t.run((ctx) => ctx.db.patch(seat, { name: "Bob Example" }));
  const id = await t.withIdentity({ subject: "bob" }).mutation(request, args);
  await t.withIdentity({ subject: "devon" }).mutation(transition, { workspaceId, id, event: "approve" });
  const order = await t.run((ctx) => ctx.db.get(id));
  expect(order?.requesterName).toBe("Bob Example");
  expect(order?.history.at(-1)?.by).toBe("devon@example.test");
});

test("a plain Clerk session uses the mirrored Clerk name for the requester", async () => {
  const { t, args } = await fixture();
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject: "bob",
    primaryEmail: "bob@example.test",
    primaryEmailVerified: true,
    name: "Bob Builder",
    deleted: false,
    eventAt: Date.now(),
  });
  const id = await t.withIdentity({ subject: "bob" }).mutation(request, args);
  const order = await t.run((ctx) => ctx.db.get(id));
  expect(order?.requesterName).toBe("Bob Builder");
  expect(order?.history.at(-1)?.by).toBe("Bob Builder");
});

test("someone without a name goes by the address they use now, not the one they joined with", async () => {
  const { t, args } = await fixture();
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject: "bob",
    primaryEmail: "bob@new.test",
    primaryEmailVerified: true,
    deleted: false,
    eventAt: Date.now(),
  });
  const id = await t.withIdentity({ subject: "bob" }).mutation(request, args);
  const order = await t.run((ctx) => ctx.db.get(id));
  expect(order?.requesterName).toBe("bob@new.test");
  expect(order?.history.at(-1)?.by).toBe("bob@new.test");
});

describe("checkout changes queued on another device", () => {
  test("an old pending cancellation cannot close a checkout the same buyer has since approved", async () => {
    const { bob, devon, alice, args, workspaceId } = await fixture();
    const id = await bob.mutation(request, args);
    const target = { workspaceId, id };
    const cancel = { ...target, event: "cancel" } as const;
    await devon.mutation(transition, { ...target, event: "approve" });
    await expect(devon.mutation(transition, cancel)).rejects.toThrow(/reload/i);
    await expect(devon.mutation(transition, { ...cancel, expectedStatus: "requested" })).rejects.toThrow(/status changed/i);
    const approved = { ...cancel, expectedStatus: "approved" } as const;
    await expect(devon.mutation(transition, approved)).rejects.toThrow(/nothing was placed/i);
    const confirmed = { ...approved, confirmedNotPlaced: true } as const;
    await expect(alice.mutation(transition, confirmed)).rejects.toThrow(/only the person/i);
    expect((await orders(bob))[0].history.map((entry) => entry.status)).toEqual(["requested", "approved"]);
    await devon.mutation(transition, confirmed);
    await expect(devon.mutation(transition, confirmed)).rejects.toThrow();
    expect((await orders(bob))[0].status).toBe("cancelled");
  });

  test("a requester can still withdraw an unapproved request from a new or older tab", async () => {
    const { bob, args, workspaceId } = await fixture();
    for (const expectedStatus of ["requested", undefined] as const) {
      const id = await bob.mutation(request, { ...args, requestKey: `pending-${expectedStatus}` });
      await bob.mutation(transition, { workspaceId, id, event: "cancel", expectedStatus });
      expect((await bob.query(api.procurement.orderById, { workspaceId, id }))?.status).toBe("cancelled");
    }
  });

  test("a fully discounted receipt is a placed order, not a zero spending limit", async () => {
    const { bob, devon, args, workspaceId } = await fixture();
    await expect(bob.mutation(request, { ...args, maxCents: 0 })).rejects.toThrow();
    const id = await bob.mutation(request, args);
    const target = { workspaceId, id };
    await devon.mutation(transition, { ...target, event: "approve" });
    const receipt = { ...target, event: "record", orderNumber: "DISCOUNT", totalCents: 0 } as const;
    for (const totalCents of [undefined, -1, 0.1, args.maxCents + 1]) {
      await expect(devon.mutation(transition, { ...receipt, totalCents })).rejects.toThrow();
    }
    await expect(devon.mutation(transition, { ...receipt, orderNumber: " " })).rejects.toThrow();
    await devon.mutation(transition, receipt);
    expect((await orders(bob))[0]).toMatchObject({ status: "ordered", totalCents: 0, orderNumber: "DISCOUNT" });
  });

  test("only an abandoned checkout allows owner reconciliation at zero", async () => {
    const { bob, devon, alice, args, workspaceId } = await fixture();
    const id = await bob.mutation(request, args);
    const target = { workspaceId, id };
    await devon.mutation(transition, { ...target, event: "approve" });
    const resolution = { kind: "paid", confirmed: true, orderNumber: "DISCOUNT", totalCents: 0 } as const;
    await expect(alice.mutation(api.procurement.reconcile, { ...target, resolution })).rejects.toThrow();
    const seat = (await alice.query(api.membership.members.list, {})).find((row) => row.userId === "devon")!;
    await alice.mutation(api.membership.members.remove, { membershipId: seat.membershipId });
    await alice.mutation(api.procurement.reconcile, { ...target, resolution });
    const order = (await orders(bob))[0];
    expect(order).toMatchObject({ status: "ordered", totalCents: 0, buyerId: "devon" });
    expect(order.history.at(-1)).toMatchObject({ reconciled: true, reconciledBy: "alice", byUserId: "alice" });
  });
});

const { correct, orderById, setOutcome } = api.procurement;
async function shipped() {
  const f = await fixture();
  const id = await f.bob.mutation(request, f.args);
  const target = { workspaceId: f.workspaceId, id };
  await f.devon.mutation(transition, { ...target, event: "approve" });
  await f.devon.mutation(transition, { ...target, event: "record", orderNumber: "WM-5582", totalCents: 2000 });
  await f.devon.mutation(transition, { ...target, event: "ship", carrier: "UPS", trackingNumber: "1Z-OLD" });
  const read = async () => (await f.bob.query(orderById, target))!;
  return { ...f, id, target, read };
}

describe("correcting a recorded receipt", () => {
  test("an admin fixes the order number, total and tracking, and the history keeps the old values", async () => {
    const { devon, target, read } = await shipped();
    const before = await read();
    const changes = {
      orderNumber: { from: "WM-5582", to: "WM-55821" },
      totalCents: { from: 2000, to: 20000 },
      carrier: { from: "UPS", to: "FedEx" },
      trackingNumber: { from: "1Z-OLD", to: "7712" },
    };
    await devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes });
    const after = await read();
    expect(after).toMatchObject({
      orderNumber: "WM-55821", totalCents: 20000, carrier: "FedEx", trackingNumber: "7712",
      status: "shipped", buyerId: "devon", maxCents: before.maxCents,
    });
    expect(after.history.slice(0, -1)).toEqual(before.history);
    expect(after.history.at(-1)).toMatchObject({
      by: "devon@example.test", byUserId: "devon", status: "shipped", corrected: changes,
    });
  });

  test("every step says who did it by id, so two people with one name stay apart", async () => {
    const { t, alice, devon, target, read } = await shipped();
    await t.run(async (ctx) => {
      const name = "Sam Rivera";
      const [owner] = await ctx.db.query("clerkUsers").collect();
      await ctx.db.patch(owner!._id, { name });
      for (const seat of await ctx.db.query("memberships").collect()) await ctx.db.patch(seat._id, { name });
    });
    await alice.mutation(transition, { ...target, event: "deliver" });
    const changes = { orderNumber: { from: "WM-5582", to: "WM-55821" } };
    await devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes });
    const { history } = await read();
    expect(history.slice(-2).map((step) => step.by)).toEqual(["Sam Rivera", "Sam Rivera"]);
    expect(history.map((step) => step.byUserId)).toEqual(["bob", "devon", "devon", "devon", "alice", "devon"]);
  });

  test("a delivered order can still be corrected, one field at a time", async () => {
    const { alice, devon, target, read } = await shipped();
    await devon.mutation(transition, { ...target, event: "deliver" });
    const changes = { totalCents: { from: 2000, to: 0 } };
    await alice.mutation(correct, { ...target, expectedActorUserId: "alice", changes });
    const order = await read();
    expect(order).toMatchObject({ status: "delivered", totalCents: 0, orderNumber: "WM-5582", trackingNumber: "1Z-OLD" });
    expect(order.history.at(-1)).toMatchObject({ by: "alice", status: "delivered", corrected: changes });
  });

  test("a form opened before someone else's fix cannot undo it", async () => {
    const { alice, devon, target, read } = await shipped();
    const first = { ...target, expectedActorUserId: "devon", changes: { orderNumber: { from: "WM-5582", to: "WM-55821" } } };
    await devon.mutation(correct, first);
    const stale = { orderNumber: { from: "WM-5582", to: "WM-99999" }, totalCents: { from: 2000, to: 2100 } };
    await expect(alice.mutation(correct, { ...target, expectedActorUserId: "alice", changes: stale }))
      .rejects.toMatchObject({ data: { code: "ORDER_CHANGED" } });
    expect(await read()).toMatchObject({ orderNumber: "WM-55821", totalCents: 2000 });
    // The same fix sent twice is one fix.
    await devon.mutation(correct, first);
    expect((await read()).history.filter((entry) => entry.corrected)).toHaveLength(1);
  });

  test.each([
    ["orderNumber", "WM-5582", "WM-1", "WM-2"],
    ["totalCents", 2000, 1, 2],
    ["carrier", "UPS", "FedEx", "DHL"],
    ["trackingNumber", "1Z-OLD", "1Z-1", "1Z-2"],
  ] as const)("a stale %s is refused, not saved over the newer one", async (field, from, first, second) => {
    const { alice, devon, target, read } = await shipped();
    await devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes: { [field]: { from, to: first } } });
    await expect(alice.mutation(correct, { ...target, expectedActorUserId: "alice", changes: { [field]: { from, to: second } } }))
      .rejects.toMatchObject({ data: { code: "ORDER_CHANGED" } });
    expect((await read())[field]).toBe(first);
  });

  test("only a current owner or admin of that workspace can correct an order", async () => {
    const { t, alice, bob, chris, devon, elsewhere, target, read } = await shipped();
    const changes = { orderNumber: { from: "WM-5582", to: "HACKED" } };
    const before = await read();
    for (const [client, expectedActorUserId, workspaceId] of [
      [bob, "bob", target.workspaceId],
      [chris, "chris", target.workspaceId],
      [chris, "chris", elsewhere],
      [t, "alice", target.workspaceId],
      [alice, "devon", target.workspaceId],
    ] as const) {
      await expect(client.mutation(correct, { ...target, workspaceId, expectedActorUserId, changes })).rejects.toThrow();
    }
    const { membershipId } = (await alice.query(api.membership.members.list, {})).find((row) => row.userId === "devon")!;
    await alice.mutation(api.membership.members.setRole, { membershipId, role: "member" });
    await expect(devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes })).rejects.toThrow();
    await alice.mutation(api.membership.members.setRole, { membershipId, role: "admin" });
    await alice.mutation(api.membership.members.remove, { membershipId });
    await expect(devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes })).rejects.toThrow();
    expect(await read()).toEqual(before);
  });

  test("there is nothing to correct until it was recorded", async () => {
    const { bob, devon, args, workspaceId } = await fixture();
    const id = await bob.mutation(request, args);
    const target = { workspaceId, id };
    const fix = { ...target, expectedActorUserId: "devon" };
    const receipt = { orderNumber: { from: "", to: "WM-1" }, totalCents: { from: 0, to: 100 } };
    await expect(devon.mutation(correct, { ...fix, changes: receipt })).rejects.toThrow();
    await devon.mutation(transition, { ...target, event: "approve" });
    await expect(devon.mutation(correct, { ...fix, changes: receipt })).rejects.toThrow();
    await devon.mutation(transition, { ...target, event: "record", orderNumber: "WM-1", totalCents: 100 });
    const tracking = { carrier: { from: "", to: "UPS" }, trackingNumber: { from: "", to: "1Z" } };
    await expect(devon.mutation(correct, { ...fix, changes: tracking })).rejects.toThrow();
    const order = await bob.query(orderById, target);
    expect(order).toMatchObject({ status: "ordered", orderNumber: "WM-1", totalCents: 100 });
    expect(order?.trackingNumber).toBeUndefined();
    expect(order?.history).toHaveLength(3);
  });

  test("a corrected value follows the rules it was recorded under", async () => {
    const { devon, target, read } = await shipped();
    const before = await read();
    for (const changes of [
      { orderNumber: { from: "WM-5582", to: " " } },
      { orderNumber: { from: "WM-5582", to: "9".repeat(97) } },
      { trackingNumber: { from: "1Z-OLD", to: "1Z\u202E" } },
      { carrier: { from: "UPS", to: "x".repeat(61) } },
      { totalCents: { from: 2000, to: -1 } },
      { totalCents: { from: 2000, to: 10.5 } },
    ]) {
      await expect(devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes })).rejects.toThrow();
    }
    expect(await read()).toEqual(before);
    const padded = { orderNumber: { from: "WM-5582", to: "  WM-55821 " } };
    await devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes: padded });
    expect((await read()).orderNumber).toBe("WM-55821");
  });

  test("a corrected total passes the approved limit only when an owner saves it", async () => {
    const { alice, devon, target, read } = await shipped();
    const over = { totalCents: { from: 2000, to: 30001 } };
    await expect(devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes: over }))
      .rejects.toMatchObject({ data: { code: "OVER_LIMIT", message: expect.stringContaining("$300.00") } });
    expect((await read()).totalCents).toBe(2000);
    await expect(alice.mutation(correct, {
      ...target, expectedActorUserId: "alice", changes: { totalCents: { from: 2000, to: 100_000_001 } },
    })).rejects.toThrow();
    await alice.mutation(correct, { ...target, expectedActorUserId: "alice", changes: over });
    expect(await read()).toMatchObject({ totalCents: 30001, maxCents: 30000 });
    // An admin can still fix anything else on it.
    const number = { orderNumber: { from: "WM-5582", to: "WM-55821" } };
    await devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes: number });
    expect(await read()).toMatchObject({ orderNumber: "WM-55821", totalCents: 30001 });
    // Bringing it back under the limit needs no exception.
    const back = { totalCents: { from: 30001, to: 30000 } };
    await devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes: back });
    expect((await read()).totalCents).toBe(30000);
  });

  test("an order stops taking corrections at 50 steps but can still be delivered", async () => {
    const { t, devon, id, target, read } = await shipped();
    await t.run(async (ctx) => {
      const order = (await ctx.db.get(id))!;
      const step = order.history.at(-1)!;
      await ctx.db.patch(id, { history: [...order.history, ...Array(50 - order.history.length).fill(step)] });
    });
    const changes = { orderNumber: { from: "WM-5582", to: "WM-55821" } };
    await expect(devon.mutation(correct, { ...target, expectedActorUserId: "devon", changes }))
      .rejects.toMatchObject({ data: { code: "HISTORY_FULL" } });
    await devon.mutation(transition, { ...target, event: "deliver" });
    expect((await read()).status).toBe("delivered");
  });
});

describe("how a bought order ended", () => {
  const steps = (order: { history: { status: string; byUserId?: string }[] }) =>
    order.history.map((step) => [step.status, step.byUserId]);

  test.each(["cancelled", "lost", "refunded"] as const)("an admin says it was %s, and nothing else on it changes", async (outcome) => {
    const { devon, target, read } = await shipped();
    const before = await read();
    await devon.mutation(setOutcome, { ...target, expectedActorUserId: "devon", expectedSteps: 4, outcome });
    const after = await read();
    expect(after).toEqual({ ...before, status: outcome, history: [...before.history, expect.anything()] });
    expect(after.history.at(-1)).toEqual({
      at: expect.any(Number), by: "devon@example.test", byUserId: "devon", status: outcome,
    });
  });

  test("a lost package can turn up, and one that arrived can be sent back", async () => {
    const { alice, devon, target, read } = await shipped();
    const asDevon = { ...target, expectedActorUserId: "devon" };
    await devon.mutation(setOutcome, { ...asDevon, expectedSteps: 4, outcome: "lost" });
    await alice.mutation(setOutcome, { ...target, expectedActorUserId: "alice", expectedSteps: 5, outcome: "delivered" });
    await devon.mutation(setOutcome, { ...asDevon, expectedSteps: 6, outcome: "refunded" });
    expect(steps(await read()).slice(-3)).toEqual([["lost", "devon"], ["delivered", "alice"], ["refunded", "devon"]]);
  });

  test("an order closed by mistake picks up where it was", async () => {
    const { bob, devon, args, target, read } = await shipped();
    const tracked = { ...target, expectedActorUserId: "devon" };
    await devon.mutation(setOutcome, { ...tracked, expectedSteps: 4, outcome: "lost" });
    await devon.mutation(setOutcome, { ...tracked, expectedSteps: 5, outcome: "in_progress" });
    expect((await read()).status).toBe("shipped");
    await devon.mutation(transition, { ...target, event: "deliver", expectedStatus: "shipped" });
    expect((await read()).status).toBe("delivered");

    const id = await bob.mutation(request, { ...args, requestKey: "not-shipped-yet" });
    const untracked = { workspaceId: target.workspaceId, id };
    const status = async () => (await bob.query(orderById, untracked))?.status;
    await devon.mutation(transition, { ...untracked, event: "approve" });
    await devon.mutation(transition, { ...untracked, event: "record", orderNumber: "WM-1", totalCents: 100 });
    const outcome = { ...untracked, expectedActorUserId: "devon" };
    await devon.mutation(setOutcome, { ...outcome, expectedSteps: 3, outcome: "cancelled" });
    await devon.mutation(setOutcome, { ...outcome, expectedSteps: 4, outcome: "in_progress" });
    expect(await status()).toBe("ordered");
    await devon.mutation(transition, { ...untracked, event: "ship", carrier: "UPS", trackingNumber: "1Z" });
    expect(await status()).toBe("shipped");
  });

  test("a request nobody bought has no outcome", async () => {
    const { t, bob, devon, args, workspaceId } = await fixture();
    for (const [n, events] of ([[], ["approve"], ["decline"], ["cancel"]] as const).entries()) {
      const id = await bob.mutation(request, { ...args, requestKey: `never-bought-${n}` });
      const target = { workspaceId, id };
      for (const event of events) await devon.mutation(transition, { ...target, event });
      const before = (await t.run((ctx) => ctx.db.get(id)))!;
      for (const outcome of ["in_progress", "delivered", "cancelled", "lost", "refunded"] as const) {
        await expect(devon.mutation(setOutcome, {
          ...target, expectedActorUserId: "devon", expectedSteps: before.history.length, outcome,
        })).rejects.toMatchObject({ data: { code: "NOT_BOUGHT" } });
      }
      expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
    }
  });

  test("a screen that is out of date can't undo what a colleague just saved", async () => {
    const { alice, devon, target, read } = await shipped();
    const lost = { ...target, expectedActorUserId: "devon", expectedSteps: 4, outcome: "lost" } as const;
    await alice.mutation(transition, { ...target, event: "deliver" });
    await expect(devon.mutation(setOutcome, lost)).rejects.toMatchObject({
      data: { code: "ORDER_CHANGED", message: expect.stringContaining("it's now delivered") },
    });
    expect((await read()).status).toBe("delivered");
    await devon.mutation(setOutcome, { ...lost, expectedSteps: 5 });
    // The same answer sent twice is one step.
    await devon.mutation(setOutcome, { ...lost, expectedSteps: 5 });
    expect(steps(await read()).slice(-2)).toEqual([["delivered", "alice"], ["lost", "devon"]]);
    // A tab that still shows it on the way can't press on either.
    await expect(alice.mutation(transition, { ...target, event: "deliver", expectedStatus: "shipped" })).rejects.toThrow();
    expect((await read()).status).toBe("lost");
  });

  test("an answer picked before a colleague closed and reopened the order is refused", async () => {
    const { alice, devon, target, read } = await shipped();
    const asAlice = { ...target, expectedActorUserId: "alice" };
    await alice.mutation(setOutcome, { ...asAlice, expectedSteps: 4, outcome: "lost" });
    await alice.mutation(setOutcome, { ...asAlice, expectedSteps: 5, outcome: "in_progress" });
    const lost = { ...target, expectedActorUserId: "devon", outcome: "lost" } as const;
    await expect(devon.mutation(setOutcome, { ...lost, expectedSteps: 4 })).rejects.toMatchObject({
      data: { code: "ORDER_CHANGED", message: expect.stringContaining("it's now shipped") },
    });
    expect((await read()).status).toBe("shipped");
    await devon.mutation(setOutcome, { ...lost, expectedSteps: 6 });
    expect((await read()).status).toBe("lost");
  });

  test("a typo fixed after someone picked an answer doesn't get in its way", async () => {
    const { alice, devon, target, read } = await shipped();
    await alice.mutation(correct, {
      ...target, expectedActorUserId: "alice", changes: { totalCents: { from: 2000, to: 2100 } },
    });
    await devon.mutation(setOutcome, { ...target, expectedActorUserId: "devon", expectedSteps: 4, outcome: "refunded" });
    expect(await read()).toMatchObject({ status: "refunded", totalCents: 2100 });
  });

  test("only a current owner or admin of that workspace can say how it ended", async () => {
    const { t, alice, bob, chris, devon, elsewhere, target, read } = await shipped();
    const end = { ...target, expectedSteps: 4, outcome: "refunded" } as const;
    const before = await read();
    for (const [client, expectedActorUserId, workspaceId] of [
      [bob, "bob", target.workspaceId],
      [chris, "chris", target.workspaceId],
      [chris, "chris", elsewhere],
      [t, "alice", target.workspaceId],
      [alice, "devon", target.workspaceId],
    ] as const) {
      await expect(client.mutation(setOutcome, { ...end, workspaceId, expectedActorUserId })).rejects.toThrow();
    }
    const { membershipId } = (await alice.query(api.membership.members.list, {})).find((row) => row.userId === "devon")!;
    await alice.mutation(api.membership.members.setRole, { membershipId, role: "member" });
    await expect(devon.mutation(setOutcome, { ...end, expectedActorUserId: "devon" })).rejects.toThrow();
    await alice.mutation(api.membership.members.setRole, { membershipId, role: "admin" });
    await alice.mutation(api.membership.members.remove, { membershipId });
    await expect(devon.mutation(setOutcome, { ...end, expectedActorUserId: "devon" })).rejects.toThrow();
    expect(await read()).toEqual(before);
    await alice.mutation(setOutcome, { ...end, expectedActorUserId: "alice" });
    expect((await read()).status).toBe("refunded");
  });

  test("changing your mind stops at 50 steps, but an order on its way can always be closed", async () => {
    const { t, devon, id, target, read } = await shipped();
    await t.run(async (ctx) => {
      const order = (await ctx.db.get(id))!;
      const step = order.history.at(-1)!;
      await ctx.db.patch(id, { history: [...order.history, ...Array(50 - order.history.length).fill(step)] });
    });
    const outcome = { ...target, expectedActorUserId: "devon" };
    await devon.mutation(setOutcome, { ...outcome, expectedSteps: 50, outcome: "lost" });
    for (const next of ["delivered", "in_progress"] as const) {
      await expect(devon.mutation(setOutcome, { ...outcome, expectedSteps: 51, outcome: next }))
        .rejects.toMatchObject({ data: { code: "HISTORY_FULL" } });
    }
    expect(await read()).toMatchObject({ status: "lost", history: { length: 51 } });
  });

  test("a closed order still takes a corrected receipt and none of the usual steps", async () => {
    const { alice, devon, target, read } = await shipped();
    await devon.mutation(setOutcome, { ...target, expectedActorUserId: "devon", expectedSteps: 4, outcome: "cancelled" });
    for (const event of ["approve", "decline", "cancel", "record", "ship", "deliver"] as const) {
      await expect(devon.mutation(transition, {
        ...target, event, orderNumber: "WM-1", totalCents: 1, carrier: "UPS", trackingNumber: "1Z", confirmedNotPlaced: true,
      })).rejects.toThrow();
    }
    const resolution = { kind: "not_placed", confirmed: true } as const;
    await expect(alice.mutation(api.procurement.reconcile, { ...target, resolution })).rejects.toThrow();
    await devon.mutation(correct, {
      ...target, expectedActorUserId: "devon", changes: { totalCents: { from: 2000, to: 2100 } },
    });
    expect(await read()).toMatchObject({ status: "cancelled", totalCents: 2100 });
  });
});
