/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { resolveIdentity } from "./guard";

/* The seat's email is the address the person had when the seat was made.
   If they change their primary email in Clerk, the label should follow the
   webhook mirror. Access must not move with it: it keys on the subject and
   the seat, never on an address. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const EVE = { subject: "eve", issuer: ISSUER, tokenIdentifier: `${ISSUER}|eve` };

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function seatBob(t: T) {
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme Kitchens",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob.old@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

async function mirror(
  t: T,
  subject: string,
  row: { primaryEmail?: string; primaryEmailVerified: boolean; deleted?: boolean; name?: string },
) {
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("clerkUsers", { subject, eventAt: now, updatedAt: now, ...row });
  });
}

const bobLabel = async (t: T) =>
  (await t.withIdentity(BOB).query(api.membership.access.me, {})).member?.email;

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("seat email for display", () => {
  test("prefers the mirror's current verified primary email", async () => {
    const t = setup();
    await seatBob(t);
    await mirror(t, "bob", { primaryEmail: "Bob.New@Acme.test", primaryEmailVerified: true });
    expect(await bobLabel(t)).toBe("bob.new@acme.test");
  });

  test("falls back to the seat email when the mirror is unverified, missing or deleted", async () => {
    const t = setup();
    await seatBob(t);
    expect(await bobLabel(t)).toBe("bob.old@acme.test");
    await mirror(t, "bob", { primaryEmail: "bob.new@acme.test", primaryEmailVerified: false });
    expect(await bobLabel(t)).toBe("bob.old@acme.test");
  });

  test("a deleted mirror row is ignored", async () => {
    const t = setup();
    await seatBob(t);
    await mirror(t, "bob", {
      primaryEmail: "bob.new@acme.test",
      primaryEmailVerified: true,
      deleted: true,
    });
    expect(await bobLabel(t)).toBe("bob.old@acme.test");
  });

  test("our staff's workspace list names the owner the same way", async () => {
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "eve");
    const t = setup();
    await seatBob(t);
    const owner = async () => {
      const paginationOpts = { numItems: 10, cursor: null };
      const list = await t.withIdentity(EVE).query(api.membership.admin.listWorkspacesPage, { paginationOpts });
      return list.page.map((workspace) => workspace.ownerEmail);
    };
    expect(await owner()).toEqual(["bob.old@acme.test"]);
    await mirror(t, "bob", { primaryEmail: "bob.new@acme.test", primaryEmailVerified: true });
    expect(await owner()).toEqual(["bob.new@acme.test"]);
  });

  test("our staff's workspace list names whoever owns it now, once the first owner has left", async () => {
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "eve");
    const t = setup();
    await seatBob(t);
    const [bobsSeat, catsSeat] = await t.run(async (ctx) => {
      const seat = (await ctx.db.query("memberships").first())!;
      const { workspaceId } = seat;
      const now = Date.now();
      const cat = { workspaceId, userId: "cat", email: "cat@acme.test", role: "admin" as const, status: "active" as const };
      return [seat._id, await ctx.db.insert("memberships", { ...cat, createdAt: now, updatedAt: now })];
    });
    await t.withIdentity(BOB).mutation(api.membership.members.setRole, { membershipId: catsSeat, role: "owner" });
    await t.withIdentity(BOB).mutation(api.membership.members.remove, { membershipId: bobsSeat });

    const paginationOpts = { numItems: 10, cursor: null };
    const list = await t.withIdentity(EVE).query(api.membership.admin.listWorkspacesPage, { paginationOpts });
    expect(list.page).toMatchObject([{ ownerEmail: "cat@acme.test", memberCount: 1 }]);
  });

  test("access does not move with the address", async () => {
    const t = setup();
    await seatBob(t);
    // Eve's mirror claims the seat's old address: she still has no access.
    await mirror(t, "eve", { primaryEmail: "bob.old@acme.test", primaryEmailVerified: true });
    // Bob's mirror moves to a new address: he keeps his seat and role.
    await mirror(t, "bob", { primaryEmail: "bob.new@acme.test", primaryEmailVerified: true });
    const eve = await t.run((ctx) => resolveIdentity(ctx, EVE));
    expect(eve.role).toBeNull();
    expect(eve.membershipId).toBeNull();
    const bob = await t.run((ctx) => resolveIdentity(ctx, BOB));
    expect(bob.role).toBe("owner");
    expect(bob.email).toBe("bob.new@acme.test");
    const eveMe = await t.withIdentity(EVE).query(api.membership.access.me, {});
    expect(eveMe.member).toBeNull();
  });
});

describe("names in the member list", () => {
  const nameInList = async (t: T) => (await t.withIdentity(BOB).query(api.membership.members.list, {}))[0]!.name;
  const seatName = (t: T, name: string) =>
    t.run(async (ctx) => ctx.db.patch((await ctx.db.query("memberships").first())!._id, { name }));

  test("are the ones people use now, not the ones they joined with", async () => {
    const t = setup();
    await seatBob(t);
    expect(await nameInList(t)).toBeNull();
    await seatName(t, "Robert");
    expect(await nameInList(t)).toBe("Robert");
    await mirror(t, "bob", { primaryEmailVerified: false, name: "Bob Builder" });
    expect(await nameInList(t)).toBe("Bob Builder");
  });

  test("fall back to the seat's name when Clerk has none, or the account is gone", async () => {
    for (const row of [{ primaryEmailVerified: true }, { primaryEmailVerified: false, name: "Bob Builder", deleted: true }]) {
      const t = setup();
      await seatBob(t);
      await seatName(t, "Robert");
      await mirror(t, "bob", row);
      expect(await nameInList(t)).toBe("Robert");
    }
  });
});
