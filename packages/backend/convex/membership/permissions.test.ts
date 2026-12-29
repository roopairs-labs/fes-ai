/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { getFunctionName, type FunctionArgs } from "convex/server";
import { expect, test } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { PERMISSIONS, roleAtLeast, type Role } from "./permissions";

/* Every cell of the permission table, tried through the public functions.
   Each action below lists the ways to do it, each role tries all of them in
   a fresh workspace, and the server has to answer what the table says. An
   action with no way listed here fails the typecheck, and a public function
   that no way calls fails the last test. */

const modules = import.meta.glob("/convex/**/*.ts");
const ROLES = ["owner", "admin", "member"] as const;

type Client = ReturnType<ReturnType<typeof convexTest>["withIdentity"]>;

/** The names of the functions the ways below have called. */
const called = new Set<string>();
const recorded = <Call extends (fn: any, ...args: any[]) => unknown>(call: Call) =>
  ((fn, ...args) => {
    called.add(getFunctionName(fn));
    return call(fn, ...args);
  }) as Call;

type World = {
  /** Holds the role under test. Olive is an owner, Ada an admin, Sam a member. */
  me: Client;
  workspaceId: Id<"workspaces">;
  seats: Record<"me" | "olive" | "ada" | "sam", Id<"memberships">>;
  order: (fields: Partial<Doc<"purchaseOrders">>) => Promise<Id<"purchaseOrders">>;
  serviceRequest: (fields: Partial<Doc<"serviceRequests">>) => Promise<Id<"serviceRequests">>;
  invite: (role: Role) => Promise<Id<"invites">>;
  threadId: Id<"threads">;
};

async function world(role: Role): Promise<World> {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const { workspaceId, seats, threadId } = await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "olive", createdAt: now });
    const seat = (userId: string, role: Role) =>
      ctx.db.insert("memberships", {
        workspaceId, userId, email: `${userId}@example.com`, role, status: "active", createdAt: now, updatedAt: now,
      });
    const seats = {
      me: await seat("me", role),
      olive: await seat("olive", "owner"),
      ada: await seat("ada", "admin"),
      sam: await seat("sam", "member"),
    };
    return {
      workspaceId,
      seats,
      threadId: await ctx.db.insert("threads", { userId: "me", title: "Cooler", createdAt: now, updatedAt: now }),
    };
  });
  const client = t.withIdentity({ subject: "me", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|me" });
  return {
    me: { ...client, query: recorded(client.query), mutation: recorded(client.mutation) },
    workspaceId,
    seats,
    threadId,
    order: (fields) =>
      t.run((ctx) =>
        ctx.db.insert("purchaseOrders", {
          ...ITEM, workspaceId, requestKey: "order-key", requestedBy: "sam", requesterName: "Sam",
          status: "requested", history: [], ...fields,
        }),
      ),
    serviceRequest: (fields) =>
      t.run((ctx) =>
        ctx.db.insert("serviceRequests", {
          ...JOB, workspaceId, createdBy: "sam", status: "submitted",
          statusHistory: [{ status: "submitted", at: now, by: "sam" }], createdAt: now, updatedAt: now, ...fields,
        }),
      ),
    invite: (role) =>
      t.run((ctx) =>
        ctx.db.insert("invites", {
          workspaceId, email: "new@example.com", role, tokenHash: "hash", invitedBy: "olive",
          expiresAt: now + 60_000, createdAt: now,
        }),
      ),
  };
}

const ITEM = {
  title: "Battery",
  url: "https://www.homedepot.com/p/battery/123456789",
  quantity: 1,
  maxCents: 5000,
  shipTo: "Warehouse",
};

const JOB = {
  company: { name: "Bay Cold Service", source: "fes" as const },
  equipment: "Walk-in cooler",
  problem: "Box is at 48F.",
  urgency: "today" as const,
  zip: "94122",
  contactName: "Jo Manager",
  contactPhone: "415-555-0199",
};

const { procurement, serviceRequests: { requests }, membership: { members, invites, workspaceSettings }, workspaceModules } = api;

/** One way to do an action. Returning false means it was hidden from them. */
type Way = (w: World) => Promise<unknown>;
type Ways = { [M in keyof typeof PERMISSIONS]: Record<keyof (typeof PERMISSIONS)[M], Record<string, Way>> };

const RECEIPT = { orderNumber: "HD-1", totalCents: 4000 };
const SHIPMENT = { carrier: "UPS", trackingNumber: "1Z999" };
/** A checkout nobody who may finish it holds any more. */
const STUCK = { status: "approved" as const, buyerId: "someone-who-left" };

const move =
  (event: "approve" | "decline" | "cancel" | "record" | "ship" | "deliver", from: Partial<Doc<"purchaseOrders">>): Way =>
  async ({ me, workspaceId, order }) =>
    me.mutation(procurement.transition, {
      workspaceId, id: await order(from), event, expectedStatus: from.status, confirmedNotPlaced: true, ...RECEIPT, ...SHIPMENT,
    });

const correct =
  (changes: FunctionArgs<typeof procurement.correct>["changes"]): Way =>
  async ({ me, workspaceId, order }) =>
    me.mutation(procurement.correct, {
      workspaceId, id: await order({ status: "shipped", ...RECEIPT, ...SHIPMENT }), expectedActorUserId: "me", changes,
    });

const setOutcome =
  (outcome: FunctionArgs<typeof procurement.setOutcome>["outcome"], from: Partial<Doc<"purchaseOrders">>): Way =>
  async ({ me, workspaceId, order }) =>
    me.mutation(procurement.setOutcome, {
      workspaceId, id: await order({ ...RECEIPT, ...from }), expectedActorUserId: "me", expectedSteps: 0, outcome,
    });

const setStatus =
  (status: "contacted" | "submitted", from: Partial<Doc<"serviceRequests">>): Way =>
  async ({ me, serviceRequest }) =>
    me.mutation(requests.updateStatus, { id: await serviceRequest(from), status, expectedRevision: 1 });

const firstPage = { numItems: 5, cursor: null };

const WAYS: Ways = {
  orders: {
    view: {
      overview: ({ me }) => me.query(procurement.overview, {}),
      list: ({ me, workspaceId }) => me.query(procurement.listOrders, { workspaceId, paginationOpts: firstPage }),
      "waiting for approval": ({ me, workspaceId }) =>
        me.query(procurement.listOrders, { workspaceId, status: "requested", paginationOpts: firstPage }),
      "by id": async ({ me, workspaceId, order }) =>
        (await me.query(procurement.orderById, { workspaceId, id: await order({}) })) !== null,
    },
    request: {
      request: ({ me, workspaceId }) =>
        me.mutation(procurement.request, { ...ITEM, workspaceId, requestKey: "po_test_key_1" }),
      "own receipt": async ({ me, workspaceId, order }) => {
        await order({ requestedBy: "me", requestKey: "po_test_key_1" });
        const receipt = { workspaceId, expectedActorUserId: "me", requestKey: "po_test_key_1" };
        return (await me.query(procurement.manualReceipt, receipt)) !== null;
      },
      "own chat request": async ({ me, workspaceId, order }) => {
        const card = { workspaceId, expectedActorUserId: "me", requestKey: `chat_${"a".repeat(64)}` };
        await order({ requestedBy: "me", requestKey: card.requestKey });
        return (await me.query(procurement.chatReceipt, card)) !== null;
      },
    },
    cancelOwnRequest: { "own request": move("cancel", { status: "requested", requestedBy: "me" }) },
    approve: {
      "Sam's request": move("approve", { status: "requested" }),
      "own request": move("approve", { status: "requested", requestedBy: "me" }),
      "is offered it": async ({ me }) => (await me.query(procurement.overview, {})).canApprove,
    },
    decline: {
      "Sam's request": move("decline", { status: "requested" }),
      "own request": move("decline", { status: "requested", requestedBy: "me" }),
    },
    cancel: {
      "Sam's request": move("cancel", { status: "requested" }),
      "a checkout they approved": move("cancel", { status: "approved", buyerId: "me" }),
      "their own, once approved": move("cancel", { status: "approved", requestedBy: "me", buyerId: "me" }),
    },
    record: {
      "a checkout they approved": move("record", { status: "approved", buyerId: "me" }),
      "their own request": move("record", { status: "approved", requestedBy: "me", buyerId: "me" }),
    },
    ship: {
      "a placed order": move("ship", { status: "ordered" }),
      "their own request": move("ship", { status: "ordered", requestedBy: "me", buyerId: "me" }),
    },
    deliver: {
      "a placed order": move("deliver", { status: "ordered" }),
      "a shipped order": move("deliver", { status: "shipped" }),
      "their own request": move("deliver", { status: "shipped", requestedBy: "me", buyerId: "me" }),
    },
    correct: {
      "the order number": correct({ orderNumber: { from: "HD-1", to: "HD-2" } }),
      "a total within the limit": correct({ totalCents: { from: 4000, to: 4500 } }),
      "the tracking": correct({ carrier: { from: "UPS", to: "FedEx" }, trackingNumber: { from: "1Z999", to: "9999" } }),
    },
    setOutcome: {
      "a placed order, cancelled": setOutcome("cancelled", { status: "ordered" }),
      "a shipped order, lost": setOutcome("lost", { status: "shipped", ...SHIPMENT }),
      "a delivered order, refunded": setOutcome("refunded", { status: "delivered" }),
      "a closed order, back in progress": setOutcome("in_progress", { status: "cancelled" }),
      "their own request": setOutcome("cancelled", { status: "ordered", requestedBy: "me", buyerId: "me" }),
    },
    reconcile: {
      "a stuck checkout, not placed": async ({ me, workspaceId, order }) =>
        me.mutation(procurement.reconcile, {
          workspaceId, id: await order(STUCK), resolution: { kind: "not_placed", confirmed: true },
        }),
      "a stuck checkout, paid": async ({ me, workspaceId, order }) =>
        me.mutation(procurement.reconcile, {
          workspaceId, id: await order(STUCK), resolution: { kind: "paid", confirmed: true, ...RECEIPT },
        }),
      "sees it on the order": async ({ me, workspaceId, order }) =>
        (await me.query(procurement.orderById, { workspaceId, id: await order(STUCK) }))!.recovery !== null,
      "sees it in the list": async ({ me, workspaceId, order }) => {
        await order(STUCK);
        return (await me.query(procurement.listOrders, { workspaceId, paginationOpts: firstPage })).page[0]!.abandoned;
      },
      "a total over the limit": correct({ totalCents: { from: 4000, to: 9900 } }),
    },
  },
  requests: {
    view: {
      page: ({ me, workspaceId }) =>
        me.query(requests.listPage, { workspaceId, expectedActorUserId: "me", paginationOpts: firstPage }),
      "older tabs' list": ({ me }) => me.query(requests.list, {}),
      "by id": async ({ me, serviceRequest }) => (await me.query(requests.get, { id: await serviceRequest({}) })) !== null,
    },
    create: {
      create: ({ me, workspaceId }) => me.mutation(requests.create, { ...JOB, workspaceId, requestKey: "job-key-1" }),
      "from a card": ({ me, workspaceId }) =>
        me.mutation(requests.createBound, { ...JOB, workspaceId, requestKey: "job-key-1", expectedCreator: "me" }),
      "card receipt": ({ me, workspaceId, threadId }) =>
        me.query(requests.cardAttempt, {
          workspaceId, expectedCreator: "me", threadId, savedPhase: "phase", source: "fes", companyId: "bay-cold",
        }),
    },
    updateOwn: {
      status: setStatus("contacted", { createdBy: "me" }),
      cancel: async ({ me, serviceRequest }) =>
        me.mutation(requests.cancel, { id: await serviceRequest({ createdBy: "me" }), expectedRevision: 1 }),
    },
    updateOthers: {
      status: setStatus("contacted", {}),
      cancel: async ({ me, serviceRequest }) =>
        me.mutation(requests.cancel, { id: await serviceRequest({}), expectedRevision: 1 }),
    },
    reopen: {
      "own completed": setStatus("submitted", { createdBy: "me", status: "completed" }),
      "own cancelled": setStatus("submitted", { createdBy: "me", status: "cancelled" }),
      "own completed, cancelled": async ({ me, serviceRequest }) =>
        me.mutation(requests.cancel, { id: await serviceRequest({ createdBy: "me", status: "completed" }), expectedRevision: 1 }),
    },
  },
  team: {
    view: { list: ({ me }) => me.query(members.list, {}) },
    leave: { leave: ({ me, seats }) => me.mutation(members.remove, { membershipId: seats.me }) },
    invite: {
      "a member": ({ me }) => me.mutation(invites.create, { email: "new@example.com", role: "member" }),
      "an admin": ({ me }) => me.mutation(invites.create, { email: "new@example.com", role: "admin" }),
      list: ({ me }) => me.query(invites.list, {}),
      resend: async ({ me, invite }) => me.mutation(invites.resend, { inviteId: await invite("admin") }),
      "change its role": async ({ me, invite }) =>
        me.mutation(invites.setRole, { inviteId: await invite("member"), role: "admin" }),
      "copy its link": async ({ me, invite }) => me.mutation(invites.copyLink, { inviteId: await invite("admin") }),
      withdraw: async ({ me, invite }) => me.mutation(invites.revoke, { inviteId: await invite("admin") }),
    },
    changeRole: {
      "member to admin": ({ me, seats }) =>
        me.mutation(members.setRole, { membershipId: seats.sam, role: "admin" }),
      "admin to member": ({ me, seats }) =>
        me.mutation(members.setRole, { membershipId: seats.ada, role: "member" }),
      "your own": ({ me, seats }) => me.mutation(members.setRole, { membershipId: seats.me, role: "admin" }),
    },
    remove: {
      "a member": ({ me, seats }) => me.mutation(members.remove, { membershipId: seats.sam }),
      "an admin": ({ me, seats }) => me.mutation(members.remove, { membershipId: seats.ada }),
    },
    renameWorkspace: {
      rename: ({ me, workspaceId }) =>
        me.mutation(workspaceSettings.rename, { expectedWorkspaceId: workspaceId, name: "Acme Cooling" }),
    },
    manageOwners: {
      invite: ({ me }) => me.mutation(invites.create, { email: "new@example.com", role: "owner" }),
      "resend an invite": async ({ me, invite }) => me.mutation(invites.resend, { inviteId: await invite("owner") }),
      "raise an invite": async ({ me, invite }) =>
        me.mutation(invites.setRole, { inviteId: await invite("admin"), role: "owner" }),
      "lower an invite": async ({ me, invite }) =>
        me.mutation(invites.setRole, { inviteId: await invite("owner"), role: "admin" }),
      "copy an invite's link": async ({ me, invite }) =>
        me.mutation(invites.copyLink, { inviteId: await invite("owner") }),
      withdraw: async ({ me, invite }) => me.mutation(invites.revoke, { inviteId: await invite("owner") }),
      promote: ({ me, seats }) => me.mutation(members.setRole, { membershipId: seats.sam, role: "owner" }),
      "promote an admin": ({ me, seats }) => me.mutation(members.setRole, { membershipId: seats.ada, role: "owner" }),
      "promote yourself": ({ me, seats }) => me.mutation(members.setRole, { membershipId: seats.me, role: "owner" }),
      demote: ({ me, seats }) => me.mutation(members.setRole, { membershipId: seats.olive, role: "admin" }),
      remove: ({ me, seats }) => me.mutation(members.remove, { membershipId: seats.olive }),
    },
    setOwnConnections: {
      read: async ({ me }) => {
        await me.query(workspaceSettings.ownConnections, {});
      },
      change: ({ me, workspaceId }) =>
        me.mutation(workspaceSettings.setOwnConnections, { expectedWorkspaceId: workspaceId, allowed: false }),
    },
    setModules: {
      read: async ({ me, seats }) => (await me.query(workspaceModules.member, { membershipId: seats.sam })) !== null,
      change: ({ me, workspaceId, seats }) =>
        me.mutation(workspaceModules.setMember, {
          expectedWorkspaceId: workspaceId, expectedActorUserId: "me", targetMembershipId: seats.sam,
          targetUserId: "sam", module: "orders", enabled: false,
        }),
      "change Requests": ({ me, workspaceId, seats }) =>
        me.mutation(workspaceModules.setMember, {
          expectedWorkspaceId: workspaceId, expectedActorUserId: "me", targetMembershipId: seats.sam,
          targetUserId: "sam", module: "requests", enabled: false,
        }),
    },
  },
};

/** How the server says no to a role. */
const REFUSALS = new Set(["FORBIDDEN", "OVER_LIMIT", "Only a workspace owner or admin can do that."]);

/** The server's answer. Anything but a clean yes or a refusal by role is
 *  reported as it is, so a broken setup can't pass for a refusal. */
async function answer(way: Way, role: Role): Promise<string> {
  try {
    const result = await way(await world(role));
    return result === false ? "refused" : "allowed";
  } catch (error) {
    const data = (error as { data?: string | { code: string } }).data;
    const reason = typeof data === "object" ? data.code : (data ?? (error as Error).message);
    return REFUSALS.has(reason) ? "refused" : reason;
  }
}

const cells = Object.entries(PERMISSIONS).flatMap(([module, actions]) =>
  Object.entries(actions).flatMap(([action, min]) =>
    ROLES.map((role) => ({
      cell: `${module}.${action}`,
      role,
      expected: roleAtLeast(role, min) ? "allowed" : "refused",
      ways: (WAYS as Record<string, Record<string, Record<string, Way>>>)[module]![action]!,
    })),
  ),
);

test.each(cells)("$cell: $role is $expected", async ({ role, expected, ways }) => {
  const answers: Record<string, string> = {};
  for (const [name, way] of Object.entries(ways)) answers[name] = await answer(way, role);
  expect(answers).toEqual(Object.fromEntries(Object.keys(ways).map((name) => [name, expected])));
});

const FILES = [
  "procurement",
  "serviceRequests/requests",
  "membership/members",
  "membership/invites",
  "membership/workspaceSettings",
  "workspaceModules",
];

test("every public function in these files is tried above", async () => {
  for (const ways of Object.values(WAYS).flatMap((actions) => Object.values(actions))) {
    for (const way of Object.values(ways)) await answer(way, "owner");
  }
  const names = await Promise.all(
    FILES.map(async (file) => {
      const exported = Object.entries((await modules[`/convex/${file}.ts`]!()) as Record<string, { isPublic?: boolean }>);
      return exported.filter(([, fn]) => fn.isPublic).map(([name]) => `${file}:${name}`);
    }),
  );
  // These have no row: whoever is invited may open and accept an invite, and
  // anyone may read their own module switches.
  expect(names.flat().filter((name) => !called.has(name)).sort()).toEqual([
    "membership/invites:accept",
    "membership/invites:preview",
    "workspaceModules:mine",
  ]);
});
