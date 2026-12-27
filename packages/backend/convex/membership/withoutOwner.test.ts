/// <reference types="vite/client" />
import { beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { as, mirror, seedWorkspace, setup, type T } from "./invites.fixtures";

/* What our staff see of a workspace that lost its only owner. */

const OPS = "ops";

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", OPS);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

let sent = 0;
const deleteAccount = (t: T, subject: string) =>
  t.mutation(internal.membership.clerkEvents.apply, {
    messageId: `msg_${++sent}`,
    event: { type: "user.deleted", subject, eventAt: Date.now() },
  });
/** An account deleted before that ended its seat. */
const deletedEarlier = (t: T, subject: string) =>
  t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject, primaryEmail: null, primaryEmailVerified: false, deleted: true, eventAt: Date.now(),
  });

const withoutOwner = async (t: T, numItems = 50, cursor: string | null = null) =>
  await as(t, OPS).query(api.membership.admin.listWithoutOwnerPage, { paginationOpts: { numItems, cursor } });
const listed = async (t: T) => (await withoutOwner(t)).page;
const picker = async (t: T) => {
  const { page } = await as(t, OPS).query(api.membership.admin.listWorkspacesPage, {
    paginationOpts: { numItems: 50, cursor: null },
  });
  return page.map(({ name, hasOwner, ownerEmail, memberCount }) => ({ name, hasOwner, ownerEmail, memberCount }));
};

describe("a workspace that lost its only owner", () => {
  test("is listed with the people who could take over, until one of them has", async () => {
    const t = setup();
    await seedWorkspace(t, "Beta", [["gus", "owner"]]);
    const { workspaceId } = await seedWorkspace(t, "Acme", [["ann", "owner"], ["cat", "member"], ["bob", "admin"]]);
    await mirror(t, "bob", "bob@new.test", "Bob Lee");
    expect(await listed(t)).toEqual([]);

    await deleteAccount(t, "ann");
    const [acme, ...rest] = await listed(t);
    expect(rest).toEqual([]);
    expect(acme).toEqual({
      workspaceId,
      name: "Acme",
      people: [
        { membershipId: expect.any(String), name: "Bob Lee", email: "bob@new.test", role: "admin" },
        { membershipId: expect.any(String), name: null, email: "cat@acme.test", role: "member" },
      ],
    });

    await t.mutation(internal.membership.accountEvents.appointOwner, {
      membershipId: acme!.people[0]!.membershipId as Id<"memberships">,
    });
    expect(await listed(t)).toEqual([]);
  });

  test("reads as one without an owner, also while the deleted owner's seat is still there", async () => {
    const t = setup();
    await seedWorkspace(t, "Acme", [["ann", "owner"], ["olga", "owner"], ["bob", "admin"], ["cat", "member"]]);
    await deletedEarlier(t, "ann");
    expect(await picker(t)).toEqual([{ name: "Acme", hasOwner: true, ownerEmail: "olga@acme.test", memberCount: 4 }]);
    expect(await listed(t)).toEqual([]);

    await deletedEarlier(t, "olga");
    await deletedEarlier(t, "cat");
    expect(await picker(t)).toEqual([{ name: "Acme", hasOwner: false, ownerEmail: null, memberCount: 4 }]);
    // Nobody whose account is gone can take over.
    expect((await listed(t)).map(({ people }) => people.map(({ email }) => email))).toEqual([["bob@acme.test"]]);
  });

  test("offers nobody whose seat had already ended", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, "Acme", [["ann", "owner"], ["bob", "admin"], ["cat", "member"]]);
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    await deleteAccount(t, "ann");
    expect((await listed(t)).map(({ people }) => people.map(({ email }) => email))).toEqual([["cat@acme.test"]]);
  });

  test("still has an owner when we have no address for them", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, "Acme", [["ann", "owner"], ["bob", "admin"]]);
    await t.run((ctx) => ctx.db.patch(seats.ann!, { email: "" }));
    expect(await picker(t)).toEqual([{ name: "Acme", hasOwner: true, ownerEmail: null, memberCount: 2 }]);
    expect(await listed(t)).toEqual([]);
  });

  test("isn't listed when nobody is left to take over", async () => {
    const t = setup();
    await seedWorkspace(t, "Solo", [["ann", "owner"]]);
    await seedWorkspace(t, "Pair", [["kim", "owner"], ["lee", "member"]]);
    await deleteAccount(t, "ann");
    for (const who of ["kim", "lee"]) await deletedEarlier(t, who);
    expect(await listed(t)).toEqual([]);
    expect(await picker(t)).toMatchObject([{ name: "Pair", hasOwner: false }, { name: "Solo", hasOwner: false, memberCount: 0 }]);
  });

  test("isn't listed when it's our own, whose owners are our platform admins", async () => {
    const t = setup();
    const { workspaceId } = await seedWorkspace(t, "Roopairs", [["ann", "owner"], ["bob", "admin"]]);
    await t.run((ctx) => ctx.db.patch(workspaceId, { kind: "platform" }));
    await deleteAccount(t, "ann");
    expect(await picker(t)).toMatchObject([{ name: "Roopairs", hasOwner: false, memberCount: 1 }]);
    expect(await listed(t)).toEqual([]);
  });

  const leave = (t: T, membershipId: Id<"memberships">) =>
    as(t, "ann").mutation(api.membership.members.remove, { membershipId });
  test.each([
    ["left", leave],
    ["deleted their account", (t: T) => deleteAccount(t, "ann")],
  ])("is listed once someone is let back into one whose only person %s", async (_, goAway) => {
    const t = setup();
    const { workspaceId, seats } = await seedWorkspace(t, "Solo", [["ann", "owner"]]);
    await goAway(t, seats.ann!);
    expect(await listed(t)).toEqual([]);
    // Our staff can't let anyone in as an owner.
    const now = Date.now();
    await t.run((ctx) =>
      ctx.db.insert("memberships", {
        workspaceId, userId: "ann2", email: "ann@acme.test", role: "admin", status: "active", createdAt: now, updatedAt: now,
      }),
    );
    expect(await listed(t)).toMatchObject([{ name: "Solo", people: [{ email: "ann@acme.test", role: "admin" }] }]);
  });

  test("isn't listed when nobody ever joined it", async () => {
    const t = setup();
    await t.run((ctx) =>
      ctx.db.insert("workspaces", { name: "Not Joined", ownerUserId: "dee", createdAt: Date.now(), kind: "company" }),
    );
    expect(await listed(t)).toEqual([]);
    expect(await picker(t)).toEqual([{ name: "Not Joined", hasOwner: false, ownerEmail: null, memberCount: 0 }]);
  });

  test("names from before they were kept as one plain line are cleaned here", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, "Acme \u202EHVAC", [["ann", "owner"], ["bob", "admin"], ["cat", "member"]]);
    await mirror(t, "bob", "bob@acme.test", "Bob Lee");
    await t.run(async (ctx) => {
      const bob = await ctx.db.query("clerkUsers").withIndex("by_subject", (q) => q.eq("subject", "bob")).unique();
      await ctx.db.patch(bob!._id, { name: "Bob\u202E Lee" });
      await ctx.db.patch(seats.cat!, { name: "\u2067Cat Ito" });
    });
    await deleteAccount(t, "ann");
    const [acme] = await listed(t);
    expect(acme).toMatchObject({ name: "Acme HVAC", people: [{ name: "Bob Lee" }, { name: "Cat Ito" }] });
  });

  test("lists its first 50 people, admins before members", async () => {
    const t = setup();
    const crowd = Array.from({ length: 50 }, (_, i): [string, "member"] => [`member${i}`, "member"]);
    await seedWorkspace(t, "Acme", [["ann", "owner"], ...crowd, ["bob", "admin"]]);
    await deleteAccount(t, "ann");
    const [acme] = await listed(t);
    expect(acme!.people).toHaveLength(50);
    expect(acme!.people[0]).toMatchObject({ email: "bob@acme.test", role: "admin" });
  });

  test("is found on whichever page it is", async () => {
    const t = setup();
    await seedWorkspace(t, "Oldest", [["ann", "owner"], ["bob", "admin"]]);
    for (const name of ["Second", "Third"]) await seedWorkspace(t, name, [[name, "owner"]]);
    await deleteAccount(t, "ann");
    const first = await withoutOwner(t, 2);
    expect(first).toMatchObject({ page: [], isDone: false });
    expect(await withoutOwner(t, 2, first.continueCursor)).toMatchObject({ page: [{ name: "Oldest" }] });
  });
});
