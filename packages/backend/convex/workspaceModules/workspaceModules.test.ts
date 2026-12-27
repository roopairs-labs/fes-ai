/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");

const who = (subject: string) => ({
  subject,
  issuer: "https://test.fes.ai",
  tokenIdentifier: `https://test.fes.ai|${subject}`,
  email: `${subject}@example.com`,
  emailVerified: true,
});

const FULL = { integrations: true, agents: true, orders: true, requests: true };

type T = ReturnType<typeof convexTest>;
type Client = ReturnType<T["withIdentity"]>;
type Seeded = Awaited<ReturnType<typeof seed>>;

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === "object" && "code" in data) {
      return String((data as { code: unknown }).code);
    }
    return `UNCODED: ${(error as Error).message}`;
  }
  return undefined;
}

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const acme = await ctx.db.insert("workspaces", { name: "Acme Kitchens", ownerUserId: "owner", createdAt: now, kind: "company" });
    const beta = await ctx.db.insert("workspaces", { name: "Beta Foods", ownerUserId: "gus", createdAt: now });
    const seat = (
      workspaceId: Id<"workspaces">,
      userId: string,
      role: "owner" | "admin" | "member",
      status: "active" | "removed" = "active",
    ) =>
      ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.com`,
        role,
        status,
        createdAt: now,
        updatedAt: now,
      });
    const seats = {
      owner: await seat(acme, "owner", "owner"),
      admin: await seat(acme, "admin", "admin"),
      alice: await seat(acme, "alice", "member"),
      bob: await seat(acme, "bob", "member"),
      rita: await seat(acme, "rita", "member", "removed"),
      gus: await seat(beta, "gus", "owner"),
      gina: await seat(beta, "gina", "member"),
    };
    return { acme, beta, seats };
  });
}

let keys = 0;
const key = () => `module-key-${++keys}`;

const orderArgs = (workspaceId: Id<"workspaces">) => ({
  workspaceId,
  title: "Battery",
  url: "https://www.homedepot.com/p/battery/123456789",
  shipTo: "Warehouse",
  quantity: 1,
  maxCents: 5000,
  requestKey: key(),
});

const requestArgs = (workspaceId: Id<"workspaces">) => ({
  company: { name: "Bay Cold Service", phone: "(415) 555-0100", source: "fes" as const, slug: "bay-cold" },
  equipment: "Walk-in cooler",
  brand: "True",
  problem: "Box is at 48F and climbing since this morning.",
  urgency: "today" as const,
  zip: "94122",
  contactName: "Jo Manager",
  contactPhone: "415-555-0199",
  workspaceId,
  requestKey: key(),
});

const page = { numItems: 25, cursor: null };

function setArgs(
  s: Seeded,
  actor: string,
  target: "alice" | "bob" | "admin" | "owner" | "rita" | "gina",
  module: "orders" | "requests",
  enabled: boolean,
) {
  return {
    expectedWorkspaceId: s.acme,
    expectedActorUserId: actor,
    targetMembershipId: s.seats[target],
    targetUserId: target,
    module,
    enabled,
  };
}

/** Every public Orders function a member can reach, each with its own error code. */
async function ordersCodes(client: Client, s: Seeded, orderId: Id<"purchaseOrders">) {
  return {
    overview: await code(client.query(api.procurement.overview, {})),
    listOrders: await code(client.query(api.procurement.listOrders, { workspaceId: s.acme, paginationOpts: page })),
    orderById: await code(client.query(api.procurement.orderById, { workspaceId: s.acme, id: orderId })),
    request: await code(client.mutation(api.procurement.request, orderArgs(s.acme))),
    transition: await code(
      client.mutation(api.procurement.transition, { workspaceId: s.acme, id: orderId, event: "cancel" }),
    ),
  };
}

async function requestsCodes(client: Client, s: Seeded, requestId: Id<"serviceRequests">) {
  return {
    create: await code(client.mutation(api.serviceRequests.requests.create, requestArgs(s.acme))),
    list: await code(client.query(api.serviceRequests.requests.list, {})),
    get: await code(client.query(api.serviceRequests.requests.get, { id: requestId })),
    updateStatus: await code(
      client.mutation(api.serviceRequests.requests.updateStatus, { id: requestId, status: "contacted" }),
    ),
    cancel: await code(client.mutation(api.serviceRequests.requests.cancel, { id: requestId })),
  };
}

const ALL_DENIED_ORDERS = {
  overview: "MODULE_DISABLED",
  listOrders: "MODULE_DISABLED",
  orderById: "MODULE_DISABLED",
  request: "MODULE_DISABLED",
  transition: "MODULE_DISABLED",
};
const ALL_DENIED_REQUESTS = {
  create: "MODULE_DISABLED",
  list: "MODULE_DISABLED",
  get: "MODULE_DISABLED",
  updateStatus: "MODULE_DISABLED",
  cancel: "MODULE_DISABLED",
};

describe("workspace module access", () => {
  let t: T;
  let s: Seeded;
  const as = (subject: string) => t.withIdentity(who(subject));

  beforeEach(async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    vi.stubEnv("FES_OWNER_EMAILS", "");
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
    t = convexTest(schema, modules);
    s = await seed(t);
  });
  afterEach(() => vi.unstubAllEnvs());

  /** One order and one service request alice created while she had both. */
  async function aliceRecords() {
    const orderId = await as("alice").mutation(api.procurement.request, orderArgs(s.acme));
    const requestId = await as("alice").mutation(api.serviceRequests.requests.create, requestArgs(s.acme));
    return { orderId, requestId };
  }

  async function rowsFor(userId: string) {
    return await t.run(async (ctx) =>
      (await ctx.db.query("workspaceModules").collect()).filter((row) => row.userId === userId),
    );
  }

  test("an unconfigured workspace keeps every role on both modules", async () => {
    for (const subject of ["owner", "admin", "alice"]) {
      expect(await as(subject).query(api.workspaceModules.mine, {})).toMatchObject({
        workspaceId: s.acme,
        userId: subject,
        ...FULL,
      });
    }
    const { orderId, requestId } = await aliceRecords();
    expect(await as("alice").query(api.procurement.orderById, { workspaceId: s.acme, id: orderId })).not.toBeNull();
    expect(await as("alice").query(api.serviceRequests.requests.get, { id: requestId })).not.toBeNull();
  });

  test("no seat: mine is null and management is refused without seating anyone", async () => {
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "plat");
    expect(await as("stranger").query(api.workspaceModules.mine, {})).toBeNull();
    expect(await as("rita").query(api.workspaceModules.mine, {})).toBeNull();
    expect(await as("plat").query(api.workspaceModules.mine, {})).toBeNull();
    expect(await code(as("rita").query(api.workspaceModules.member, { membershipId: s.seats.alice }))).toBe("NOT_A_MEMBER");
    for (const actor of ["stranger", "rita", "plat"]) {
      expect(await code(as(actor).mutation(api.workspaceModules.setMember, setArgs(s, actor, "alice", "orders", false))))
        .toBe("NOT_A_MEMBER");
    }
    const platSeats = await t.run(async (ctx) =>
      (await ctx.db.query("memberships").collect()).filter((row) => row.userId === "plat"),
    );
    expect(platSeats).toEqual([]);
    expect(await rowsFor("alice")).toEqual([]);
    expect(await code(t.query(api.workspaceModules.mine, {}))).toBe("NOT_SIGNED_IN");
  });

  test("turning Orders off denies every Orders read and write, deep links included", async () => {
    const { orderId, requestId } = await aliceRecords();
    const result = await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "orders", false));
    expect(result).toEqual({ workspaceId: s.acme, userId: "alice", ...FULL, orders: false });
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ orders: false, requests: true });
    expect(await ordersCodes(as("alice"), s, orderId)).toEqual(ALL_DENIED_ORDERS);
    // Requests stay on, and so does bob, and so do owners and admins.
    expect(await as("alice").query(api.serviceRequests.requests.get, { id: requestId })).not.toBeNull();
    expect(await as("bob").query(api.procurement.orderById, { workspaceId: s.acme, id: orderId })).not.toBeNull();
    expect(await as("owner").query(api.procurement.orderById, { workspaceId: s.acme, id: orderId })).not.toBeNull();
    // A hand-made client sending a different workspace or a junk id still hits the module gate first.
    expect(await code(as("alice").query(api.procurement.orderById, { workspaceId: s.beta, id: "junk" }))).toBe("MODULE_DISABLED");
  });

  test("turning Requests off denies every Requests read and write", async () => {
    const { orderId, requestId } = await aliceRecords();
    await as("owner").mutation(api.workspaceModules.setMember, setArgs(s, "owner", "alice", "requests", false));
    expect(await requestsCodes(as("alice"), s, requestId)).toEqual(ALL_DENIED_REQUESTS);
    expect(await as("alice").query(api.procurement.orderById, { workspaceId: s.acme, id: orderId })).not.toBeNull();
    expect(await as("bob").query(api.serviceRequests.requests.list, {})).toHaveLength(1);
  });

  test("an old tab cannot queue a write under the next person on the same team", async () => {
    const { orderId, requestId } = await aliceRecords();
    const owner = as("owner");
    const stale = { expectedActorUserId: "admin" };
    const order = { workspaceId: s.acme, id: orderId, ...stale };
    const service = api.serviceRequests.requests;
    const results = [
      await code(owner.mutation(api.procurement.request, { ...orderArgs(s.acme), ...stale })),
      await code(owner.mutation(api.procurement.transition, { ...order, event: "approve" })),
      await code(owner.mutation(api.procurement.reconcile, { ...order, resolution: { kind: "not_placed", confirmed: true } })),
      await code(owner.mutation(service.updateStatus, { ...stale, id: requestId, status: "contacted" })),
      await code(owner.mutation(service.cancel, { ...stale, id: requestId })),
    ];
    expect(results).toEqual(Array(5).fill("ACCOUNT_CHANGED"));
    expect((await owner.query(api.procurement.listOrders, { workspaceId: s.acme, paginationOpts: page })).page).toHaveLength(1);
    expect((await owner.query(service.get, { id: requestId }))?.status).toBe("submitted");
    await owner.mutation(api.procurement.transition, { ...order, expectedActorUserId: "owner", event: "approve" });
    await owner.mutation(service.updateStatus, { id: requestId, expectedActorUserId: "owner", status: "contacted" });
  });

  test("revoking Requests also blocks checking a saved card or submitting its draft", async () => {
    const threadId = await t.run((ctx) => ctx.db.insert("threads", {
      userId: "alice", title: "Cooler", createdAt: 1, updatedAt: 1,
    }));
    const apiCalls = api.serviceRequests.requests;
    const args = { workspaceId: s.acme, expectedCreator: "alice", threadId };
    const card = { ...args, source: "fes" as const, savedPhase: "phase-1", companyId: "bay-cold" };
    const attempt = await as("alice").query(apiCalls.cardAttempt, card);
    expect(attempt?.receipt).toBe(false);
    await as("owner").mutation(api.workspaceModules.setMember, setArgs(s, "owner", "alice", "requests", false));
    expect(await code(as("alice").query(apiCalls.cardAttempt, card))).toBe("MODULE_DISABLED");
    expect(await code(as("alice").mutation(apiCalls.createBound, {
      ...requestArgs(s.acme), ...args, requestKey: attempt!.key,
    }))).toBe("MODULE_DISABLED");
    expect(await as("bob").query(apiCalls.list, {})).toHaveLength(0);
  });

  test("re-enabling restores access and each switch only touches its module", async () => {
    const { orderId, requestId } = await aliceRecords();
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "orders", false));
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "requests", false));
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ orders: false, requests: false });
    await as("owner").mutation(api.workspaceModules.setMember, setArgs(s, "owner", "alice", "orders", true));
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ orders: true, requests: false });
    expect(await as("alice").query(api.procurement.orderById, { workspaceId: s.acme, id: orderId })).not.toBeNull();
    expect(await code(as("alice").query(api.serviceRequests.requests.get, { id: requestId }))).toBe("MODULE_DISABLED");
    await as("owner").mutation(api.workspaceModules.setMember, setArgs(s, "owner", "alice", "requests", true));
    expect(await as("alice").query(api.serviceRequests.requests.get, { id: requestId })).not.toBeNull();
  });

  test("a repeated click writes nothing", async () => {
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "orders", false));
    const [first] = await rowsFor("alice");
    await as("owner").mutation(api.workspaceModules.setMember, setArgs(s, "owner", "alice", "orders", false));
    const [again] = await rowsFor("alice");
    expect(again).toEqual(first);
    // Turning on a module that was never off does not create a row.
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "bob", "requests", true));
    expect(await rowsFor("bob")).toEqual([]);
  });

  test("ordinary members cannot read or change anyone's switches, including their own", async () => {
    expect(await code(as("alice").query(api.workspaceModules.member, { membershipId: s.seats.bob }))).toBe("FORBIDDEN");
    expect(await code(as("alice").mutation(api.workspaceModules.setMember, setArgs(s, "alice", "bob", "orders", false))))
      .toBe("FORBIDDEN");
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "orders", false));
    expect(await code(as("alice").mutation(api.workspaceModules.setMember, setArgs(s, "alice", "alice", "orders", true))))
      .toBe("FORBIDDEN");
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ orders: false });
  });

  test("owners and admins always keep both modules and cannot be restricted", async () => {
    expect(await code(as("owner").mutation(api.workspaceModules.setMember, setArgs(s, "owner", "admin", "orders", false))))
      .toBe("FULL_ACCESS_ROLE");
    expect(await code(as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "owner", "requests", false))))
      .toBe("FULL_ACCESS_ROLE");
    expect(await code(as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "admin", "orders", false))))
      .toBe("FULL_ACCESS_ROLE");
    await expect(as("owner").mutation(api.workspaceModules.setMember, setArgs(s, "owner", "admin", "orders", false)))
      .rejects.toThrow("Owners and admins always have Integrations, Agents, Orders and Service requests.");
    expect(await as("owner").query(api.workspaceModules.member, { membershipId: s.seats.admin })).toMatchObject({
      workspaceId: s.acme,
      userId: "owner",
      member: { membershipId: s.seats.admin, userId: "admin", role: "admin", ...FULL, configurable: false, updatedAt: null },
    });
  });

  test("role changes take effect on the next call, and demotion brings the restriction back", async () => {
    const { orderId } = await aliceRecords();
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "orders", false));
    await as("owner").mutation(api.membership.members.setRole, { membershipId: s.seats.alice, role: "admin" });
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ role: "admin", ...FULL });
    expect(await as("alice").query(api.procurement.orderById, { workspaceId: s.acme, id: orderId })).not.toBeNull();
    await as("owner").mutation(api.membership.members.setRole, { membershipId: s.seats.alice, role: "member" });
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ role: "member", orders: false });
    expect(await code(as("alice").query(api.procurement.listOrders, { workspaceId: s.acme, paginationOpts: page })))
      .toBe("MODULE_DISABLED");
    // An admin who loses the role loses management on the next click.
    await as("owner").mutation(api.membership.members.setRole, { membershipId: s.seats.admin, role: "member" });
    expect(await code(as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "bob", "orders", false))))
      .toBe("FORBIDDEN");
  });

  test("removal and rejoin keep the restriction instead of granting full access", async () => {
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "requests", false));
    await as("owner").mutation(api.membership.members.remove, { membershipId: s.seats.alice });
    expect(await as("alice").query(api.workspaceModules.mine, {})).toBeNull();
    expect(await code(as("alice").query(api.serviceRequests.requests.list, {}))).toBe("NOT_A_MEMBER");
    expect(await code(as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "requests", true))))
      .toBe("NOT_FOUND");
    expect(await as("admin").query(api.workspaceModules.member, { membershipId: s.seats.alice })).toBeNull();
    await t.run(async (ctx) => ctx.db.patch(s.seats.alice, { status: "active" }));
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ orders: true, requests: false });
    expect(await code(as("alice").query(api.serviceRequests.requests.list, {}))).toBe("MODULE_DISABLED");
  });

  test("a restriction in one workspace never reaches another, and admins cannot cross over", async () => {
    expect(await code(as("gus").mutation(api.workspaceModules.setMember, {
      ...setArgs(s, "gus", "alice", "orders", false),
      expectedWorkspaceId: s.beta,
    }))).toBe("NOT_FOUND");
    expect(await as("gus").query(api.workspaceModules.member, { membershipId: s.seats.alice })).toBeNull();
    expect(await code(as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "gina", "orders", false))))
      .toBe("NOT_FOUND");
    expect(await as("admin").query(api.workspaceModules.member, { membershipId: s.seats.gina })).toBeNull();
    expect(await rowsFor("alice")).toEqual([]);
    expect(await rowsFor("gina")).toEqual([]);

    await as("gus").mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: s.beta,
      expectedActorUserId: "gus",
      targetMembershipId: s.seats.gina,
      targetUserId: "gina",
      module: "orders",
      enabled: false,
    });
    expect(await as("gina").query(api.workspaceModules.mine, {})).toMatchObject({ workspaceId: s.beta, orders: false });
    // Gina moves to Acme: Beta's row stays behind and Acme starts her on both.
    await t.run(async (ctx) => {
      await ctx.db.patch(s.seats.gina, { status: "removed" });
      await ctx.db.insert("memberships", {
        workspaceId: s.acme, userId: "gina", email: "gina@example.com", role: "member",
        status: "active", createdAt: Date.now(), updatedAt: Date.now(),
      });
    });
    expect(await as("gina").query(api.workspaceModules.mine, {})).toMatchObject({ workspaceId: s.acme, ...FULL });
    expect(await as("gina").query(api.procurement.listOrders, { workspaceId: s.acme, paginationOpts: page }))
      .toMatchObject({ page: [] });
  });

  test("stale or foreign identifiers are refused and change nothing", async () => {
    const stale = [
      [{ expectedWorkspaceId: s.beta }, "WORKSPACE_CHANGED"],
      [{ expectedActorUserId: "owner" }, "ACCOUNT_CHANGED"],
      [{ targetMembershipId: s.seats.bob }, "MEMBER_CHANGED"],
      [{ targetMembershipId: s.seats.gina }, "MEMBER_CHANGED"],
      [{ targetUserId: "nobody" }, "NOT_FOUND"],
      [{ targetUserId: "rita", targetMembershipId: s.seats.rita }, "NOT_FOUND"],
    ] as const;
    for (const [override, expected] of stale) {
      expect(await code(as("admin").mutation(api.workspaceModules.setMember, {
        ...setArgs(s, "admin", "alice", "orders", false),
        ...override,
      }))).toBe(expected);
    }
    expect(await t.run(async (ctx) => await ctx.db.query("workspaceModules").collect())).toEqual([]);
    expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject(FULL);
  });

  test("invite-only mode enforces the same switches", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const { orderId, requestId } = await aliceRecords();
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "orders", false));
    await as("admin").mutation(api.workspaceModules.setMember, setArgs(s, "admin", "alice", "requests", false));
    expect(await ordersCodes(as("alice"), s, orderId)).toEqual(ALL_DENIED_ORDERS);
    expect(await requestsCodes(as("alice"), s, requestId)).toEqual(ALL_DENIED_REQUESTS);
    expect(await code(as("stranger").query(api.workspaceModules.mine, {}))).toBe("NOT_A_MEMBER");
  });
});
