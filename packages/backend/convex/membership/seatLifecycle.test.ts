/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* What happens to a seat after it is granted: leaving, handing a workspace
   to another owner, coming back, and the address a teammate sees. */

const modules = import.meta.glob("/convex/**/*.ts");

const ISSUER = "https://test.fes.ai";
/* Clerk's plain session token: no email or name claims. */
const person = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});

type T = ReturnType<typeof setup>;
type Role = "owner" | "admin" | "member";

function setup() {
  return convexTest(schema, modules);
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code === undefined ? `UNCODED: ${(error as Error).message}` : String(data.code);
  }
  return undefined;
}

/** Pretend the Clerk webhook already mirrored this address. */
async function mirrorEmail(t: T, subject: string, email: string, verified = true) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    primaryEmailVerified: verified,
    deleted: false,
    eventAt: Date.now(),
  });
}

async function seedWorkspace(t: T, name: string, people: Array<[string, Role]>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name,
      ownerUserId: people[0]![0],
      createdAt: now,
      kind: "company",
    });
    const seats: Record<string, Id<"memberships">> = {};
    for (const [userId, role] of people) {
      seats[userId] = await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    return { workspaceId, seats };
  });
}

const seedAcme = (t: T) =>
  seedWorkspace(t, "Acme HVAC", [
    ["ann", "owner"],
    ["bob", "admin"],
    ["cat", "member"],
  ]);

async function inviteToken(t: T, inviter: string, email: string, role: Role = "member") {
  const { inviteUrl } = await t
    .withIdentity(person(inviter))
    .mutation(api.membership.invites.create, { email, role });
  return inviteUrl.split("/invite/")[1]!;
}

const roster = (t: T, viewer: string) =>
  t.withIdentity(person(viewer)).query(api.membership.members.list, {});

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a used invite", () => {
  test("repeating accept with a live seat succeeds and reports the seat's current role", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const token = await inviteToken(t, "bob", "dee@acme.test");
    const asDee = t.withIdentity(person("dee"));
    await asDee.mutation(api.membership.invites.accept, { token });
    const seat = (await roster(t, "bob")).find((row) => row.userId === "dee")!;
    await t
      .withIdentity(person("bob"))
      .mutation(api.membership.members.setRole, { membershipId: seat.membershipId, role: "admin" });
    expect(await asDee.mutation(api.membership.invites.accept, { token })).toEqual({
      workspaceId,
      role: "admin",
    });
  });

  test("does not report success to the person who used it once their seat has ended", async () => {
    const t = setup();
    await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const token = await inviteToken(t, "bob", "dee@acme.test");
    const asDee = t.withIdentity(person("dee"));
    await asDee.mutation(api.membership.invites.accept, { token });
    const seat = (await roster(t, "bob")).find((row) => row.userId === "dee")!;
    await t
      .withIdentity(person("bob"))
      .mutation(api.membership.members.remove, { membershipId: seat.membershipId });

    expect(await code(asDee.mutation(api.membership.invites.accept, { token }))).toBe("INVITE_USED");
    expect((await asDee.query(api.membership.access.me, {})).member).toBeNull();
  });

  test("does not report success once the person sits in another workspace", async () => {
    const t = setup();
    await seedAcme(t);
    await seedWorkspace(t, "Beta Refrigeration", [["gus", "owner"]]);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const first = await inviteToken(t, "bob", "dee@acme.test");
    const asDee = t.withIdentity(person("dee"));
    await asDee.mutation(api.membership.invites.accept, { token: first });
    const seat = (await roster(t, "dee")).find((row) => row.isYou)!;
    await asDee.mutation(api.membership.members.remove, { membershipId: seat.membershipId });
    const second = await inviteToken(t, "gus", "dee@acme.test");
    await asDee.mutation(api.membership.invites.accept, { token: second });

    expect(await code(asDee.mutation(api.membership.invites.accept, { token: first }))).toBe("INVITE_USED");
  });
});

describe("the roster's addresses", () => {
  test("shows a teammate's current verified address after they change it", async () => {
    const t = setup();
    await seedAcme(t);
    await mirrorEmail(t, "bob", "bob.new@acme.test");
    const emails = Object.fromEntries((await roster(t, "ann")).map((row) => [row.userId, row.email]));
    expect(emails).toEqual({
      ann: "ann@acme.test",
      bob: "bob.new@acme.test",
      cat: "cat@acme.test",
    });
  });

  test("keeps the seat's address while the new one is unverified", async () => {
    const t = setup();
    await seedAcme(t);
    await mirrorEmail(t, "bob", "bob.new@acme.test", false);
    expect((await roster(t, "ann")).find((row) => row.userId === "bob")?.email).toBe("bob@acme.test");
  });
});

describe("handing a workspace over", () => {
  test("the only owner can leave once they have made someone else an owner", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const asAnn = t.withIdentity(person("ann"));
    const leave = () => asAnn.mutation(api.membership.members.remove, { membershipId: seats.ann! });
    expect(await code(leave())).toBe("LAST_OWNER");

    await asAnn.mutation(api.membership.members.setRole, { membershipId: seats.bob!, role: "owner" });
    await leave();

    expect((await asAnn.query(api.membership.access.me, {})).member).toBeNull();
    expect((await roster(t, "bob")).map((row) => [row.userId, row.role])).toEqual([
      ["bob", "owner"],
      ["cat", "member"],
    ]);
  });

  test("someone who left can join another workspace", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const beta = await seedWorkspace(t, "Beta Refrigeration", [["gus", "owner"]]);
    await mirrorEmail(t, "cat", "cat@acme.test");
    const token = await inviteToken(t, "gus", "cat@acme.test");
    const asCat = t.withIdentity(person("cat"));
    expect(await code(asCat.mutation(api.membership.invites.accept, { token }))).toBe("ALREADY_IN_WORKSPACE");

    await asCat.mutation(api.membership.members.remove, { membershipId: seats.cat! });
    expect(await asCat.mutation(api.membership.invites.accept, { token })).toEqual({
      workspaceId: beta.workspaceId,
      role: "member",
    });
  });
});

describe("someone alone in their workspace", () => {
  test("can leave it to join another team, and the invites they sent stop working", async () => {
    const t = setup();
    const own = await seedWorkspace(t, "Sam's Kitchen", [["sam", "owner"]]);
    const beta = await seedWorkspace(t, "Beta Refrigeration", [["gus", "owner"]]);
    await mirrorEmail(t, "sam", "sam@acme.test");
    await mirrorEmail(t, "pal", "pal@acme.test");
    const toPal = await inviteToken(t, "sam", "pal@acme.test");
    const toSam = await inviteToken(t, "gus", "sam@acme.test");
    const asSam = t.withIdentity(person("sam"));
    expect(await code(asSam.mutation(api.membership.invites.accept, { token: toSam }))).toBe("ALREADY_IN_WORKSPACE");

    const before = await t.run((ctx) => ctx.db.get(own.workspaceId));
    await asSam.mutation(api.membership.members.remove, { membershipId: own.seats.sam! });

    expect((await asSam.query(api.membership.access.me, {})).member).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(own.workspaceId))).toEqual(before);
    const asPal = t.withIdentity(person("pal"));
    expect(await code(asPal.mutation(api.membership.invites.accept, { token: toPal }))).toBe("INVITE_REVOKED");
    expect(await asSam.mutation(api.membership.invites.accept, { token: toSam })).toEqual({
      workspaceId: beta.workspaceId,
      role: "member",
    });
  });

  test("can't step down instead: the workspace they are in keeps its owner", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, "Sam's Kitchen", [["sam", "owner"]]);
    const stepDown = t
      .withIdentity(person("sam"))
      .mutation(api.membership.members.setRole, { membershipId: seats.sam!, role: "admin" });
    expect(await code(stepDown)).toBe("LAST_OWNER");
  });

  test("a teammate counts only while they have a seat and an account", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const asAnn = t.withIdentity(person("ann"));
    const leave = () => asAnn.mutation(api.membership.members.remove, { membershipId: seats.ann! });
    await asAnn.mutation(api.membership.members.remove, { membershipId: seats.bob! });
    expect(await code(leave())).toBe("LAST_OWNER");
    // Deleted before we ended the seats of deleted accounts, so cat's is still there.
    await t.run((ctx) =>
      ctx.db.insert("clerkUsers", { subject: "cat", primaryEmailVerified: false, deleted: true, eventAt: 1, updatedAt: 1 }),
    );
    expect(await code(leave())).toBeUndefined();
  });

  test("an owner whose account is gone can't remove the last one who can still run it", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, "Sam's Kitchen", [["ann", "owner"], ["eve", "owner"]]);
    // Deleted before we ended the seats of deleted accounts, so ann's is still there.
    await t.run((ctx) =>
      ctx.db.insert("clerkUsers", { subject: "ann", primaryEmailVerified: false, deleted: true, eventAt: 1, updatedAt: 1 }),
    );
    const asAnn = t.withIdentity(person("ann"));
    expect(await code(asAnn.mutation(api.membership.members.remove, { membershipId: seats.eve! }))).toBe("LAST_OWNER");
  });

  test("gets it back, as its owner, when our staff let them in again", async () => {
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "ops");
    const t = setup();
    const { workspaceId, seats } = await seedWorkspace(t, "Sam's Kitchen", [["sam", "owner"]]);
    await mirrorEmail(t, "sam", "sam@acme.test");
    const asSam = t.withIdentity(person("sam"));
    await asSam.mutation(api.membership.members.remove, { membershipId: seats.sam! });

    const { requestId } = await asSam.mutation(api.membership.access.requestAccess, { name: "Sam" });
    await t.withIdentity(person("ops")).mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "existing_workspace", workspaceId, role: "admin" },
    });
    const [invite] = (await asSam.query(api.membership.access.me, {})).invites;
    await asSam.mutation(api.membership.invites.accept, { inviteId: invite!.inviteId });
    await t.mutation(internal.membership.accountEvents.appointOwner, { membershipId: seats.sam! });
    expect((await asSam.query(api.membership.access.me, {})).member).toMatchObject({
      workspaceName: "Sam's Kitchen",
      role: "owner",
    });
  });
});
