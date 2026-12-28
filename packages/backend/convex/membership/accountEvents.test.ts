/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { deliver, userDeleted, userEvent, WEBHOOK_SECRET } from "./clerkWebhook.fixtures";
import { takeOffer } from "./invites.fixtures";

/* What a deleted Clerk account leaves behind. Clerk only tells us afterwards,
   so nobody can be asked to hand over first. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type Role = "owner" | "admin" | "member";

const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { data?: { code?: string } }) => error.data?.code ?? String(error),
  );

/** A workspace where everyone's address has been confirmed by the webhook. */
async function company(t: T, people: Record<string, Role>) {
  const seats: Record<string, Id<"memberships">> = {};
  const workspaceId = await t.run(async (ctx) => {
    const now = Date.now();
    const id = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: Object.keys(people)[0]!, createdAt: now, kind: "company" });
    for (const [userId, role] of Object.entries(people)) {
      const seat = { workspaceId: id, userId, email: `${userId}@acme.test`, role, status: "active" as const, createdAt: now, updatedAt: now };
      seats[userId] = await ctx.db.insert("memberships", seat);
    }
    return id;
  });
  for (const userId of Object.keys(people)) await mirror(t, userId, { email: `${userId}@acme.test` });
  return { workspaceId, seats };
}

let sent = 0;
const mirror = (t: T, id: string, user: { email: string; verified?: boolean; firstName?: string; lastName?: string }) =>
  deliver(t, userEvent("user.updated", { id, ...user, updatedAt: Date.now() }), { id: `msg_${++sent}` });
const deleteAccount = async (t: T, id: string, deletedAt = Date.now()) => {
  const res = await deliver(t, userDeleted(id, deletedAt), { id: `msg_${++sent}` });
  expect(res.status).toBe(200);
};
/** An account deleted before this existed: the mirror knows, the seat doesn't. */
const deletedEarlier = (t: T, subject: string) =>
  t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: null,
    primaryEmailVerified: false,
    deleted: true,
    eventAt: Date.now(),
  });
const invite = (t: T, by: string, email: string) =>
  as(t, by).mutation(api.membership.invites.create, { email, role: "admin" });
const accept = (t: T, who: string, { inviteUrl }: { inviteUrl: string }) =>
  codeOf(as(t, who).mutation(api.membership.invites.accept, { token: inviteUrl.split("/invite/")[1]! }));
const openInvites = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("invites").collect()).filter((row) => row.revokedAt === undefined).map((row) => [row.workspaceId, row.email]),
  );
const roster = (t: T, workspaceId: Id<"workspaces">) =>
  t.run(async (ctx) => {
    const seats = await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect();
    return Object.fromEntries(seats.map((seat) => [seat.userId, seat.status === "active" ? seat.role : seat.status]));
  });

/** The workspace's audit log, oldest line first. */
const log = (t: T, workspaceId: Id<"workspaces">) =>
  t.run(async (ctx) => {
    const lines = await ctx.db.query("workspaceEvents").withIndex("by_workspaceId_and_at", (q) => q.eq("workspaceId", workspaceId)).collect();
    return lines.map(({ actorUserId, event }) => ({ by: actorUserId ?? "FES AI", ...event }));
  });

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "ops");
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("when someone deletes their account", () => {
  test("their seat ends, and what they made stays", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    const { chat, grant } = await t.run(async (ctx) => {
      const now = Date.now();
      const chat = await ctx.db.insert("threads", { userId: "cat", title: "Walk-in is warm", createdAt: now, updatedAt: now });
      const teamId = await ctx.db.insert("teams", { workspaceId, name: "Line cooks", createdBy: "ann", createdAt: now });
      const grant = await ctx.db.insert("teamMembers", { teamId, workspaceId, userId: "cat", active: true, addedBy: "ann", addedAt: now });
      return { chat, grant };
    });
    expect(await as(t, "cat").query(api.threads.listForCurrentUser, {})).toHaveLength(1);

    await deleteAccount(t, "cat");

    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed" });
    expect(await t.run((ctx) => ctx.db.get(chat))).toMatchObject({ userId: "cat", title: "Walk-in is warm" });
    expect(await t.run((ctx) => ctx.db.get(grant))).toMatchObject({ active: false, removedBy: "cat" });
    // A session token outlives the account by up to a minute.
    expect(await codeOf(as(t, "cat").query(api.threads.listForCurrentUser, {}))).toBe("NOT_A_MEMBER");
    expect(errors).not.toHaveBeenCalled();
  });

  test("the workspace's log says so once, under their name, and names no member as the one who did it", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "admin" });
    await mirror(t, "cat", { email: "cat@acme.test", firstName: "Cat", lastName: "Cook" });
    await deleteAccount(t, "cat");
    await deleteAccount(t, "cat");
    expect(await log(t, workspaceId)).toEqual([
      { by: "FES AI", kind: "member_removed", userId: "cat", name: "Cat Cook", role: "admin" },
    ]);
  });

  test("their seat ends while sign-up is open to everyone too", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    await deleteAccount(t, "cat");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed" });
  });

  test("a deletion we already knew about ends a seat that was left over", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    await deletedEarlier(t, "cat");
    await deleteAccount(t, "cat");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed" });
  });

  test("open invites to them are withdrawn, and nobody else's", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    const beta = await company(t, { gus: "owner" });
    await invite(t, "ann", "cat@new.test");
    await mirror(t, "cat", { email: "cat@new.test" });
    // The seat still has the address cat joined with.
    await invite(t, "ann", "cat@acme.test");
    await invite(t, "ann", "dee@acme.test");
    await invite(t, "gus", "cat@new.test");

    await deleteAccount(t, "cat");

    expect(await openInvites(t)).toEqual([
      [workspaceId, "dee@acme.test"],
      [beta.workspaceId, "cat@new.test"],
    ]);
  });

  test("they can come back with a new account at the same address, through a new invite", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    await deleteAccount(t, "cat");
    await mirror(t, "cat_again", { email: "cat@acme.test" });
    expect(await accept(t, "cat_again", await invite(t, "ann", "cat@acme.test"))).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed", cat_again: "admin" });
  });

  test("an invite sent after the deletion still works when Clerk's message comes late", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    // An address cat had stopped using, or the invite would be refused until the message is in.
    await mirror(t, "cat", { email: "cat@new.test" });
    const deletedAt = Date.now() - 60_000;
    await mirror(t, "cat_again", { email: "cat@acme.test" });
    const newer = await invite(t, "ann", "cat@acme.test");
    await deleteAccount(t, "cat", deletedAt);
    expect(await accept(t, "cat_again", newer)).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed", cat_again: "admin" });
  });

  test("so does one that had run out before the deletion and was sent again after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    await mirror(t, "cat", { email: "cat@new.test" });
    await invite(t, "ann", "cat@acme.test");

    vi.advanceTimersByTime(60 * 86_400_000);
    const deletedAt = Date.now() - 60_000;
    await mirror(t, "cat_again", { email: "cat@acme.test" });
    const again = await invite(t, "ann", "cat@acme.test");
    await deleteAccount(t, "cat", deletedAt);
    expect(await accept(t, "cat_again", again)).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed", cat_again: "admin" });
  });

  test("so does one that was still open and was resent after the deletion", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    await mirror(t, "cat", { email: "cat@new.test" });
    const { inviteId } = await invite(t, "ann", "cat@acme.test");

    vi.advanceTimersByTime(86_400_000);
    const deletedAt = Date.now() - 60_000;
    await mirror(t, "cat_again", { email: "cat@acme.test" });
    await as(t, "ann").mutation(api.membership.invites.resend, { inviteId });
    expect(await as(t, "ann").query(api.membership.invites.list, {})).toMatchObject([{ inviteId, sentAt: Date.now() }]);
    const again = await as(t, "ann").mutation(api.membership.invites.copyLink, { inviteId });
    await deleteAccount(t, "cat", deletedAt);
    expect(await accept(t, "cat_again", again)).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed", cat_again: "admin" });
  });

  test("one sent before the deletion and not since is still withdrawn when the message comes late", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = setup();
    await company(t, { ann: "owner", cat: "member" });
    await mirror(t, "cat", { email: "cat@new.test" });
    await invite(t, "ann", "cat@acme.test");
    vi.advanceTimersByTime(60_000);
    const deletedAt = Date.now();
    vi.advanceTimersByTime(60_000);
    await deleteAccount(t, "cat", deletedAt);
    expect(await openInvites(t)).toEqual([]);
  });

  test("an owner's seat ends too when another owner stays", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", olga: "owner", bob: "admin" });
    await deleteAccount(t, "ann");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", olga: "owner", bob: "admin" });
    expect(errors).not.toHaveBeenCalled();
  });

  test("the only owner's seat ends, nobody is promoted, and it is reported", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", bob: "admin", cat: "member" });
    await deleteAccount(t, "ann");

    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", bob: "admin", cat: "member" });
    expect(errors).toHaveBeenCalledExactlyOnceWith("workspace_without_owner", { workspaceId });
    const [listed] = (await as(t, "ops").query(api.membership.admin.listWorkspacesPage, { paginationOpts: { numItems: 10, cursor: null } })).page;
    expect(listed).toMatchObject({ workspaceId, ownerEmail: null, memberCount: 2 });
    // The people who are left can go on working, and are only reported once.
    expect(await codeOf(as(t, "bob").mutation(api.membership.invites.create, { email: "new@acme.test", role: "member" }))).toBe("ok");
    await deleteAccount(t, "cat");
    await deleteAccount(t, "bob");
    expect(errors).toHaveBeenCalledTimes(1);
  });

  test("an owner whose own account is already gone doesn't count as the one who stays", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", olga: "owner", bob: "admin" });
    await deletedEarlier(t, "olga");
    await deleteAccount(t, "ann");
    expect(errors).toHaveBeenCalledExactlyOnceWith("workspace_without_owner", { workspaceId });
  });

  test("a member who is left counts, also when an admin listed before them has no account", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", bob: "admin", cat: "member" });
    await deletedEarlier(t, "bob");
    await deleteAccount(t, "ann");
    expect(errors).toHaveBeenCalledExactlyOnceWith("workspace_without_owner", { workspaceId });
  });

  test("nothing is reported when nobody with an account is left to take over", async () => {
    const t = setup();
    const { seats } = await company(t, { ann: "owner", bob: "admin", cat: "member" });
    // Bob still has an account but no seat, and cat a seat but no account.
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    await deletedEarlier(t, "cat");
    await deleteAccount(t, "ann");
    expect(errors).not.toHaveBeenCalled();
  });

  test("one of our own admins doesn't get the seat back from a tab left open", async () => {
    const t = setup();
    await mirror(t, "ops", { email: "ops@fes.test" });
    // Their first change is what gives them a seat.
    expect(await codeOf(invite(t, "ops", "new@fes.test"))).toBe("ok");
    await deleteAccount(t, "ops");
    expect(await codeOf(invite(t, "ops", "newer@fes.test"))).toBe("NOT_A_MEMBER");
    expect(await t.run(async (ctx) => (await ctx.db.query("memberships").collect()).map((seat) => seat.status))).toEqual(["removed"]);
  });

  test("one of our own admins is one only while their account exists", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner" });
    await mirror(t, "pat", { email: "pat@shop.test" });
    const { requestId } = await as(t, "pat").mutation(api.membership.access.requestAccess, { name: "Pat" });
    const ops = as(t, "ops");
    const tried = async () => ({
      shown: (await ops.query(api.membership.access.me, {})).platformAdmin,
      requests: await codeOf(ops.query(api.membership.access.listRequests, {})),
      workspaces: await codeOf(ops.query(api.membership.admin.listWorkspacesPage, { paginationOpts: { numItems: 10, cursor: null } })),
      queuedWork: await t.query(internal.membership.turnAccess.stillAllowed, { userId: "ops" }),
    });
    // Before Clerk has told us anything about them, too.
    expect(await tried()).toEqual({ shown: true, requests: "ok", workspaces: "ok", queuedWork: true });
    await deleteAccount(t, "ops");
    expect(await tried()).toEqual({ shown: false, requests: "FORBIDDEN", workspaces: "FORBIDDEN", queuedWork: false });
    const placement = { kind: "existing_workspace" as const, workspaceId, role: "admin" as const };
    expect(await codeOf(ops.mutation(api.membership.access.decideRequest, { requestId, decision: "approve", placement }))).toBe("FORBIDDEN");
  });

  test("invites they sent stop working, and so do those from one of our own admins", async () => {
    const t = setup();
    await company(t, { ann: "owner", bob: "admin", cat: "admin" });
    await mirror(t, "ops", { email: "ops@fes.test" });
    const senders = ["ann", "bob", "cat", "ops"];
    for (const by of senders) await mirror(t, `${by}_guest`, { email: `${by}_guest@new.test` });
    const links = await Promise.all(senders.map((by) => invite(t, by, `${by}_guest@new.test`)));
    // Bob sent his after deleting his account, before Clerk's message came in.
    await deleteAccount(t, "bob", Date.now() - 60_000);
    // These two still have a seat.
    await deletedEarlier(t, "ann");
    await deletedEarlier(t, "ops");

    const answers: Record<string, string> = {};
    for (const [i, by] of senders.entries()) answers[by] = await accept(t, `${by}_guest`, links[i]!);
    expect(answers).toEqual({ ann: "INVITE_REVOKED", bob: "INVITE_REVOKED", cat: "ok", ops: "INVITE_REVOKED" });
  });

  test("someone without a seat, or a second message about the same person, changes nothing", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    await deleteAccount(t, "stranger");
    await deleteAccount(t, "cat");
    const before = await t.run((ctx) => ctx.db.query("memberships").collect());
    await deleteAccount(t, "cat");
    expect(await t.run((ctx) => ctx.db.query("memberships").collect())).toEqual(before);
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", cat: "removed" });
  });
});

describe("accounts deleted before their seat ended with them", () => {
  const cleanup = (t: T, args: { dryRun?: boolean } = {}) =>
    t.action(internal.membership.accountEvents.endDeletedSeats, args);

  test("lose it when an operator asks, however many accounts come first", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (let i = 0; i < 150; i++) {
        await ctx.db.insert("clerkUsers", { subject: `other_${i}`, primaryEmailVerified: false, eventAt: 1, updatedAt: 1 });
      }
    });
    const { workspaceId } = await company(t, { ann: "owner", olga: "owner", bob: "admin", cat: "member" });
    await deletedEarlier(t, "olga");
    await deletedEarlier(t, "cat");
    await deletedEarlier(t, "stranger");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", olga: "owner", bob: "admin", cat: "member" });

    expect(await cleanup(t)).toEqual({ ended: 2, withoutOwner: [] });
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", olga: "removed", bob: "admin", cat: "removed" });
    expect(await cleanup(t)).toEqual({ ended: 0, withoutOwner: [] });
  });

  test("a last owner keeps theirs and the workspace is listed once, until someone is appointed", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { ann: "owner", olga: "owner", bob: "admin" });
    await deletedEarlier(t, "ann");
    await deletedEarlier(t, "olga");
    expect(await cleanup(t)).toEqual({ ended: 0, withoutOwner: [workspaceId] });
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", olga: "owner", bob: "admin" });

    await t.mutation(internal.membership.accountEvents.appointOwner, { membershipId: seats.bob! });
    expect(await cleanup(t)).toEqual({ ended: 2, withoutOwner: [] });
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", olga: "removed", bob: "owner" });
  });

  test("a last owner loses theirs too when nobody else is left, so they can come back", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { ann: "owner", bob: "member", cat: "member" });
    // Bob still has an account, but no longer a seat here.
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    await deletedEarlier(t, "ann");
    await deletedEarlier(t, "cat");
    await mirror(t, "ann_again", { email: "ann@acme.test" });
    const { requestId } = await as(t, "ann_again").mutation(api.membership.access.requestAccess, { name: "Ann" });
    const letBackIn = () =>
      codeOf(
        as(t, "ops").mutation(api.membership.access.decideRequest, {
          requestId,
          decision: "approve",
          placement: { kind: "existing_workspace", workspaceId, role: "admin" },
        }),
      );
    expect(await letBackIn()).toBe("EMAIL_SEAT_TAKEN");

    expect(await cleanup(t)).toEqual({ ended: 2, withoutOwner: [] });
    expect(await letBackIn()).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", bob: "removed", cat: "removed", ann_again: "admin" });
    // Being let in never makes someone an owner, so we appoint her as well.
    const again = await t.run((ctx) => ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", "ann_again")).unique());
    await t.mutation(internal.membership.accountEvents.appointOwner, { membershipId: again!._id });
    expect(await roster(t, workspaceId)).toMatchObject({ ann: "removed", ann_again: "owner" });
  });

  test("someone who still has an account keeps theirs, whatever a second row about them says", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", bob: "admin" });
    await t.run((ctx) => ctx.db.insert("clerkUsers", { subject: "bob", primaryEmailVerified: false, deleted: true, eventAt: 1, updatedAt: 1 }));
    expect(await cleanup(t)).toEqual({ ended: 0, withoutOwner: [] });
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", bob: "admin" });
  });

  test("each one that ends gets a line in its own workspace's log, once", async () => {
    const t = setup();
    const acme = await company(t, { ann: "owner", cat: "member" });
    const diner = await company(t, { kim: "owner", lee: "admin" });
    for (const who of ["cat", "kim", "lee"]) await deletedEarlier(t, who);
    await cleanup(t);
    await cleanup(t);
    const ended = (userId: string, role: Role) => ({ by: "FES AI", kind: "member_removed", userId, name: "Pat Lee", role });
    expect(await log(t, acme.workspaceId)).toEqual([ended("cat", "member")]);
    expect(await log(t, diner.workspaceId)).toEqual([ended("kim", "owner"), ended("lee", "admin")]);
  });

  test("a dry run gives the same answer and changes nothing", async () => {
    const t = setup();
    await company(t, { ann: "owner", olga: "owner", cat: "member" });
    await company(t, { kim: "owner", lee: "admin" });
    // To the address cat had stopped using, because one with a seat can't be invited.
    await mirror(t, "cat", { email: "cat@new.test" });
    await invite(t, "ann", "cat@acme.test");
    for (const who of ["olga", "cat", "kim"]) await deletedEarlier(t, who);
    const everything = () =>
      t.run(async (ctx) => [
        await ctx.db.query("memberships").collect(),
        await ctx.db.query("invites").collect(),
        await ctx.db.query("workspaceEvents").collect(),
      ]);
    const before = await everything();
    const answer = await cleanup(t, { dryRun: true });
    expect(await everything()).toEqual(before);
    expect(answer).toEqual({ ended: 2, withoutOwner: [expect.any(String)] });
    expect(await cleanup(t)).toEqual(answer);
    expect(await everything()).not.toEqual(before);
  });

  test("the answer adds up what every batch did", async () => {
    const t = setup();
    const alone = await company(t, { ann: "owner", bob: "admin", cat: "member" });
    const shared = await company(t, { gus: "owner" });
    await deletedEarlier(t, "ann");
    await deletedEarlier(t, "cat");
    await t.run(async (ctx) => {
      for (let i = 0; i < 230; i++) {
        const gone = { userId: `gone_${i}`, email: `gone_${i}@acme.test`, role: i % 2 ? ("owner" as const) : ("member" as const) };
        await ctx.db.insert("clerkUsers", { subject: gone.userId, primaryEmailVerified: false, deleted: true, eventAt: 1, updatedAt: 1 });
        await ctx.db.insert("memberships", { workspaceId: shared.workspaceId, ...gone, status: "active", createdAt: 1, updatedAt: 1 });
      }
    });

    expect(await cleanup(t)).toEqual({ ended: 231, withoutOwner: [alone.workspaceId] });
    expect(await roster(t, alone.workspaceId)).toEqual({ ann: "owner", bob: "admin", cat: "removed" });
    expect(Object.values(await roster(t, shared.workspaceId)).filter((role) => role !== "removed")).toEqual(["owner"]);
  });

  test("open invites to them are withdrawn, unless they were sent after the deletion", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member", eve: "member" });
    // Each address is invited while nobody with a seat uses it, or it would be refused.
    await invite(t, "ann", "cat@new.test");
    for (const who of ["cat", "eve"]) await mirror(t, who, { email: `${who}@new.test` });
    for (const email of ["cat@acme.test", "dee@acme.test"]) await invite(t, "ann", email);
    for (const who of ["cat", "eve"]) await deletedEarlier(t, who);
    vi.setSystemTime(Date.now() + 60_000);
    await mirror(t, "eve_again", { email: "eve@new.test" });
    const newer = await invite(t, "ann", "eve@new.test");
    await cleanup(t);
    expect(await accept(t, "eve_again", newer)).toBe("ok");
    expect(await openInvites(t)).toEqual([[workspaceId, "dee@acme.test"], [workspaceId, "eve@new.test"]]);
  });
});

describe("a seat left over from before", () => {
  test.each(["removing it", "making them a member"])(
    "%s by hand withdraws every open invite to them, also one sent after the deletion",
    async (what) => {
      const t = setup();
      const { seats } = await company(t, { ann: "owner", bob: "admin" });
      // The invite goes to bob's last address. The one his seat was made with is refused until it ends.
      await mirror(t, "bob", { email: "bob@new.test" });
      await deletedEarlier(t, "bob");
      vi.setSystemTime(Date.now() + 60_000);
      await mirror(t, "bob_again", { email: "bob@new.test" });
      const newer = await invite(t, "ann", "bob@new.test");
      const membershipId = seats.bob!;
      if (what === "removing it") await as(t, "ann").mutation(api.membership.members.remove, { membershipId });
      else await as(t, "ann").mutation(api.membership.members.setRole, { membershipId, role: "member" });
      expect(await accept(t, "bob_again", newer)).toBe("INVITE_REVOKED");
    },
  );
});

describe("leaving and stepping down", () => {
  test("the last owner with an account can do neither, whatever other owners the list shows", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { ann: "owner", olga: "owner", bob: "admin" });
    await deletedEarlier(t, "olga");
    const ann = as(t, "ann");
    expect(await codeOf(ann.mutation(api.membership.members.remove, { membershipId: seats.ann! }))).toBe("LAST_OWNER");
    expect(await codeOf(ann.mutation(api.membership.members.setRole, { membershipId: seats.ann!, role: "member" }))).toBe("LAST_OWNER");
    // Olga's seat can still be cleared away.
    expect(await codeOf(ann.mutation(api.membership.members.remove, { membershipId: seats.olga! }))).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", olga: "removed", bob: "admin" });
  });

  test("an owner can go when the one who stays is listed after a deleted one", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { olga: "owner", ann: "owner", pia: "owner" });
    await deletedEarlier(t, "olga");
    expect(await codeOf(as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.ann! }))).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ olga: "owner", ann: "removed", pia: "owner" });
  });

  test("an owner whose new address isn't verified yet still counts, and so do the invites they sent", async () => {
    const t = setup();
    const { seats } = await company(t, { ann: "owner", olga: "owner" });
    const sentByOlga = await invite(t, "olga", "dee@acme.test");
    await mirror(t, "olga", { email: "olga@new.test", verified: false });
    await mirror(t, "dee", { email: "dee@acme.test" });
    expect(await codeOf(as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.ann! }))).toBe("ok");
    expect(await accept(t, "dee", sentByOlga)).toBe("ok");
  });

  test("an invite to an address the person never confirmed stays: it may be someone else's", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { ann: "owner", cat: "member" });
    await mirror(t, "cat", { email: "cat@new.test" });
    await invite(t, "ann", "cat@acme.test");
    await invite(t, "ann", "dee@acme.test");
    await mirror(t, "cat", { email: "dee@acme.test", verified: false });
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.cat! });
    expect(await openInvites(t)).toEqual([[workspaceId, "dee@acme.test"]]);
  });
});

describe("appointing an owner", () => {
  const appoint = (t: T, membershipId: Id<"memberships">) =>
    codeOf(t.mutation(internal.membership.accountEvents.appointOwner, { membershipId }));

  test("works once the only owner's account is gone", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { ann: "owner", bob: "admin" });
    expect(await appoint(t, seats.bob!)).toBe("HAS_OWNER");
    await deleteAccount(t, "ann");
    expect(await appoint(t, seats.bob!)).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", bob: "owner" });
    expect(await appoint(t, seats.bob!)).toBe("HAS_OWNER");
  });

  test("answers with the workspace, who owns it now and what they were", async () => {
    const t = setup();
    const { seats } = await company(t, { ann: "owner", bob: "admin" });
    await mirror(t, "bob", { email: "bob@new.test" });
    await deleteAccount(t, "ann");
    expect(await t.mutation(internal.membership.accountEvents.appointOwner, { membershipId: seats.bob! })).toEqual({
      workspace: "Acme",
      owner: "bob@new.test",
      was: "admin",
    });
  });

  test("goes in the workspace's log with the role they had, and a refusal doesn't", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { ann: "owner", bob: "admin" });
    expect(await appoint(t, seats.bob!)).toBe("HAS_OWNER");
    await deletedEarlier(t, "ann");
    expect(await appoint(t, seats.bob!)).toBe("ok");
    expect(await log(t, workspaceId)).toEqual([
      { by: "FES AI", kind: "role_changed", userId: "bob", name: "Pat Lee", from: "admin", to: "owner" },
    ]);
  });

  test("works when the owner's account was deleted before seats ended with it", async () => {
    const t = setup();
    const { workspaceId, seats } = await company(t, { ann: "owner", bob: "member" });
    await deletedEarlier(t, "ann");
    expect(await appoint(t, seats.bob!)).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "owner", bob: "owner" });
  });

  test("someone the old owner had invited comes in by asking for access, then takes over", async () => {
    const t = setup();
    const { workspaceId } = await company(t, { ann: "owner", cat: "member" });
    const fromAnn = await as(t, "ann").mutation(api.membership.invites.create, { email: "sue@acme.test", role: "owner" });
    await mirror(t, "sue", { email: "sue@acme.test" });
    await deleteAccount(t, "ann");
    expect(await accept(t, "sue", fromAnn)).toBe("INVITE_REVOKED");

    const { requestId } = await as(t, "sue").mutation(api.membership.access.requestAccess, { name: "Sue" });
    const placement = { kind: "existing_workspace" as const, workspaceId, role: "admin" as const };
    await as(t, "ops").mutation(api.membership.access.decideRequest, { requestId, decision: "approve", placement });
    await takeOffer(t, "sue");
    const seats = await t.run((ctx) => ctx.db.query("memberships").collect());
    expect(await appoint(t, seats.find((seat) => seat.userId === "sue")!._id)).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", cat: "member", sue: "owner" });
  });

  /** Our own workspace, whose owner's account is gone. */
  async function ourOwn(t: T, people: Record<string, Role>) {
    const { workspaceId, seats } = await company(t, { ann: "owner", ...people });
    await t.run((ctx) => ctx.db.patch(workspaceId, { kind: "platform" }));
    await deleteAccount(t, "ann");
    return { workspaceId, seats };
  }

  test("in our own workspace is only for platform admins, and one without a seat gets it by using the app", async () => {
    const t = setup();
    const { workspaceId, seats } = await ourOwn(t, { bob: "admin" });
    expect(await appoint(t, seats.bob!)).toBe("PLATFORM_WORKSPACE");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", bob: "admin" });

    await invite(t, "ops", "new@fes.test");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", bob: "admin", ops: "owner" });
  });

  test("in our own workspace works for a platform admin who joined it as something else", async () => {
    const t = setup();
    const { workspaceId, seats } = await ourOwn(t, { ops: "admin" });
    await invite(t, "ops", "new@fes.test");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", ops: "admin" });
    expect(await appoint(t, seats.ops!)).toBe("ok");
    expect(await roster(t, workspaceId)).toEqual({ ann: "removed", ops: "owner" });
  });

  test("needs an active seat and an account", async () => {
    const t = setup();
    const { seats } = await company(t, { ann: "owner", bob: "admin", cat: "member" });
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    await deletedEarlier(t, "cat");
    await deleteAccount(t, "ann");
    expect(await appoint(t, seats.bob!)).toBe("NOT_FOUND");
    expect(await appoint(t, seats.cat!)).toBe("NOT_FOUND");
  });
});
