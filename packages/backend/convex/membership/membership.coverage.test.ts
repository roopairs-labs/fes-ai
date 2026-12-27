/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import schema from "../schema";
import { ACCESS_ENDED_NOTICE, ensureOwnerSeat, httpAccessDenied, profileFor } from "./guard";
import { ROSTER_LIMIT } from "./members";

/* Refusals, fallbacks and edge states of the membership API. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const DAY_MS = 24 * 60 * 60 * 1000;
const DAVID = "user_david";

type Role = "owner" | "admin" | "member";
type T = ReturnType<typeof setup>;

function setup() {
  return convexTest(schema, modules);
}

/** Clerk's plain session token: no email or name claims. */
const identity = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

const as = (t: T, subject: string) => t.withIdentity(identity(subject));

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code === undefined ? `UNCODED: ${(error as Error).message}` : String(data.code);
  }
  return undefined;
}

const rows = <Name extends TableNames>(t: T, table: Name) => t.run((ctx) => ctx.db.query(table).collect());

const me = (t: T, subject: string) => as(t, subject).query(api.membership.access.me, {});
const roleOf = async (t: T, subject: string) => (await me(t, subject)).member?.role;

/** Pretend the Clerk webhook already mirrored this address. */
async function mirrorEmail(t: T, subject: string, email: string, { confirmed = true } = {}) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    primaryEmailVerified: confirmed,
    deleted: false,
    eventAt: Date.now(),
  });
}

/** Seats someone directly, without an invite. */
const seat = (t: T, workspaceId: Id<"workspaces">, userId: string, role: Role) =>
  t.run((ctx) =>
    ctx.db.insert("memberships", {
      workspaceId,
      userId,
      email: `${userId}@acme.test`,
      role,
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    }),
  );

async function seedWorkspace(
  t: T,
  people: Array<[userId: string, role: Role]>,
  { name = "Acme HVAC", kind = "company" }: { name?: string; kind?: "platform" | "company" } = {},
) {
  const workspaceId = await t.run((ctx) =>
    ctx.db.insert("workspaces", { name, kind, ownerUserId: people[0]![0], createdAt: 1 }),
  );
  const seats: Record<string, Id<"memberships">> = {};
  for (const [userId, role] of people) seats[userId] = await seat(t, workspaceId, userId, role);
  return { workspaceId, seats };
}

const seedAcme = (t: T) =>
  seedWorkspace(t, [
    ["ann", "owner"],
    ["bob", "admin"],
    ["cat", "member"],
  ]);

const tokenOf = (inviteUrl: string) => inviteUrl.split("/invite/")[1]!;

async function invite(t: T, inviter: string, email: string, role: Role = "member") {
  const created = await as(t, inviter).mutation(api.membership.invites.create, { email, role });
  return { ...created, token: tokenOf(created.inviteUrl) };
}
const accept = (t: T, subject: string, token: string) =>
  as(t, subject).mutation(api.membership.invites.accept, { token });
const revoke = (t: T, subject: string, inviteId: Id<"invites">) =>
  as(t, subject).mutation(api.membership.invites.revoke, { inviteId });
const inviteStatus = async (t: T, token: string) =>
  (await t.query(api.membership.invites.preview, { token }))?.status;

const roster = (t: T, viewer: string) => as(t, viewer).query(api.membership.members.list, {});
const setRole = (t: T, actor: string, membershipId: Id<"memberships">, role: Role) =>
  as(t, actor).mutation(api.membership.members.setRole, { membershipId, role });
const remove = (t: T, actor: string, membershipId: Id<"memberships">) =>
  as(t, actor).mutation(api.membership.members.remove, { membershipId });

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", DAVID);
  vi.stubEnv("FES_OWNER_EMAILS", "owner@roopairs.test");
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("COMPOSIO_API_KEY", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("asking for access", () => {
  type Fields = FunctionArgs<typeof api.membership.access.requestAccess>;

  async function zed() {
    const t = setup();
    await mirrorEmail(t, "zed", "zed@elsewhere.test");
    const ask = (fields: Fields) => as(t, "zed").mutation(api.membership.access.requestAccess, fields);
    return { t, ask };
  }

  test("a name is required", async () => {
    const { ask } = await zed();
    expect(await code(ask({ name: " \n " }))).toBe("INVALID_INPUT");
  });

  test.each([
    ["name", 200],
    ["company", 200],
    ["role", 200],
    ["note", 2000],
  ] as const)("the %s takes %i characters and not one more", async (field, max) => {
    const { t, ask } = await zed();
    const withLength = (length: number) => ({ name: "Zed", [field]: "x".repeat(length) });
    expect(await code(ask(withLength(max + 1)))).toBe("INVALID_INPUT");
    await ask(withLength(max));
    expect(await rows(t, "accessRequests")).toMatchObject([withLength(max)]);
  });

  test("extra spacing is tidied and a blank answer is no answer", async () => {
    const { t, ask } = await zed();
    await ask({ name: "  Zed \n  Smith ", company: "   " });
    expect(await as(t, DAVID).query(api.membership.access.listRequests, {})).toMatchObject([
      { name: "Zed Smith", company: null, role: null, note: null },
    ]);
  });

  test("asking again while pending saves the new answers and keeps the others", async () => {
    const { t, ask } = await zed();
    await ask({ name: "Zed", company: "Old Co", role: "Technician" });
    await ask({ name: "Zed Smith", company: "New Co", note: "We moved" });
    expect(await rows(t, "accessRequests")).toMatchObject([
      { name: "Zed Smith", company: "New Co", role: "Technician", note: "We moved", status: "pending" },
    ]);
  });

  test("the daily limit counts the last 24 hours only", async () => {
    const { t, ask } = await zed();
    await t.run(async (ctx) => {
      for (const age of [DAY_MS + 60_000, DAY_MS - 60_000, 60_000]) {
        await ctx.db.insert("accessRequests", {
          email: "zed@elsewhere.test",
          name: "Zed",
          userId: "zed",
          status: "denied",
          createdAt: Date.now() - age,
        });
      }
    });
    const { requestId } = await ask({ name: "Zed" });
    await as(t, DAVID).mutation(api.membership.access.decideRequest, { requestId, decision: "deny" });
    expect(await code(ask({ name: "Zed" }))).toBe("RATE_LIMITED");
  });

  test("only a sign-in that still names an old address is shown no request", async () => {
    const { t, ask } = await zed();
    await ask({ name: "Zed" });
    const requestSeenWith = async (email: string) =>
      (await t.withIdentity({ ...identity("zed"), email }).query(api.membership.access.me, {})).pendingRequest;
    expect(await requestSeenWith("zed@elsewhere.test")).toMatchObject({ status: "pending" });
    expect(await requestSeenWith(" ")).toMatchObject({ status: "pending" });
    expect(await requestSeenWith("zed@old.test")).toBeNull();
  });

  test("a platform admin already has access, so there is nothing to ask for", async () => {
    const t = setup();
    await mirrorEmail(t, DAVID, "david@roopairs.test");
    expect(await code(as(t, DAVID).mutation(api.membership.access.requestAccess, { name: "David" }))).toBe(
      "ALREADY_A_MEMBER",
    );
  });
});

describe("deciding a request", () => {
  type Decision = Omit<FunctionArgs<typeof api.membership.access.decideRequest>, "requestId">;

  async function askAs(t: T, subject: string, fields: { name: string; company?: string }) {
    await mirrorEmail(t, subject, `${subject}@elsewhere.test`);
    return (await as(t, subject).mutation(api.membership.access.requestAccess, fields)).requestId;
  }

  async function pending(fields: { name: string; company?: string } = { name: "Zed" }) {
    const t = setup();
    const requestId = await askAs(t, "zed", fields);
    const decide = (decision: Decision) =>
      as(t, DAVID).mutation(api.membership.access.decideRequest, { requestId, ...decision });
    return { t, requestId, decide };
  }

  test("the admin list is newest first, for every status or just one", async () => {
    const { t, requestId: zeds, decide } = await pending();
    const amys = await askAs(t, "amy", { name: "Amy" });
    const listed = async (status?: "pending" | "denied") =>
      (await as(t, DAVID).query(api.membership.access.listRequests, { status })).map((row) => row.requestId);
    expect(await listed("pending")).toEqual([amys, zeds]);
    await decide({ decision: "deny" });
    expect(await listed()).toEqual([amys, zeds]);
    expect(await listed("denied")).toEqual([zeds]);
    expect(await listed("pending")).toEqual([amys]);
  });

  test("the decision records who made it and when", async () => {
    const { t, decide } = await pending();
    const listed = () => as(t, DAVID).query(api.membership.access.listRequests, {});
    expect(await listed()).toMatchObject([{ status: "pending", decidedAt: null }]);
    const decidedAt = Date.now() + DAY_MS;
    vi.setSystemTime(decidedAt);
    await decide({ decision: "deny" });
    expect(await listed()).toMatchObject([{ status: "denied", decidedAt }]);
    expect(await rows(t, "accessRequests")).toMatchObject([{ decidedBy: DAVID }]);
  });

  test.each([
    ["the company they gave", { name: "Zed", company: "Elsewhere Mechanical" }, "Elsewhere Mechanical"],
    ["their name when they gave none", { name: "Zed" }, "Zed workspace"],
  ])("with no placement, approval opens a workspace named after %s", async (_label, fields, workspaceName) => {
    const { t, decide } = await pending(fields);
    await decide({ decision: "approve" });
    expect(await rows(t, "workspaces")).toMatchObject([{ name: workspaceName, ownerUserId: "zed", kind: "company" }]);
  });

  test("a request that is gone cannot be decided", async () => {
    const { t, requestId, decide } = await pending();
    await t.run((ctx) => ctx.db.delete(requestId));
    expect(await code(decide({ decision: "approve" }))).toBe("NOT_FOUND");
  });

  test("a refused request can't be approved later", async () => {
    const { decide } = await pending();
    await decide({ decision: "deny" });
    expect(await code(decide({ decision: "approve" }))).toBe("ALREADY_DECIDED");
  });

  test("a requester who has since become a platform admin is not given a company", async () => {
    const { decide } = await pending();
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", `${DAVID},zed`);
    expect(await code(decide({ decision: "approve" }))).toBe("PLATFORM_ADMIN_EMAIL");
  });

  test.each([
    ["a blank workspace name", "INVALID_INPUT", { kind: "new_workspace", name: "  " }],
    ["a workspace that no longer exists", "NOT_FOUND", "deleted workspace"],
  ] as const)("approval into %s is refused", async (_label, expected, target) => {
    const { t, decide } = await pending();
    const deletedId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("workspaces", { name: "Gone", ownerUserId: "gus", createdAt: 1 });
      await ctx.db.delete(id);
      return id;
    });
    const placement =
      target === "deleted workspace"
        ? ({ kind: "existing_workspace", workspaceId: deletedId, role: "member" } as const)
        : target;
    expect(await code(decide({ decision: "approve", placement }))).toBe(expected);
  });

  test("a new workspace name takes 120 characters and not one more", async () => {
    const { t, decide } = await pending();
    const approveAs = (name: string) => decide({ decision: "approve", placement: { kind: "new_workspace", name } });
    expect(await code(approveAs("x".repeat(121)))).toBe("INVALID_INPUT");
    await approveAs("x".repeat(120));
    expect(await rows(t, "workspaces")).toMatchObject([{ name: "x".repeat(120) }]);
  });

  /** Approves a request that carries no user id, then accepts the link the approval returns. */
  async function approveWithoutAccount(t: T, placement?: Decision["placement"]) {
    const requestId = await t.run((ctx) =>
      ctx.db.insert("accessRequests", { email: "dee@acme.test", name: "Dee", status: "pending", createdAt: 1 }),
    );
    const { inviteUrl } = await as(t, DAVID).mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement,
    });
    await mirrorEmail(t, "dee", "dee@acme.test");
    await accept(t, "dee", tokenOf(inviteUrl!));
    return (await me(t, "dee")).member;
  }

  test("a request with no account behind it is approved as an invite with the chosen role", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const placement = { kind: "existing_workspace", workspaceId, role: "admin" } as const;
    expect(await approveWithoutAccount(t, placement)).toMatchObject({ workspaceId, role: "admin" });
  });

  test("a request with no account behind it, approved into a new workspace, invites them as its owner", async () => {
    expect(await approveWithoutAccount(setup())).toMatchObject({ workspaceName: "Dee workspace", role: "owner" });
  });
});

describe("invites", () => {
  test.each([
    ["an empty address", ""],
    ["a name", "dee"],
    ["an address with no ending", "dee@acme"],
    ["two addresses at once", "dee@acme.test, eve@acme.test"],
  ])("%s cannot be invited", async (_label, email) => {
    const t = setup();
    await seedAcme(t);
    expect(await code(invite(t, "ann", email))).toBe("INVALID_INPUT");
  });

  test("an address takes 254 characters and not one more", async () => {
    const t = setup();
    await seedAcme(t);
    const withLength = (length: number) => "@acme.test".padStart(length, "d");
    expect(await code(invite(t, "ann", withLength(255)))).toBe("INVALID_INPUT");
    expect(await code(invite(t, "ann", withLength(254)))).toBeUndefined();
  });

  test.each([
    ["jane@acme.test", "j***@acme.test"],
    ["a@acme.test", "a**@acme.test"],
  ])("a withdrawn link sent to %s previews as %s", async (email, masked) => {
    const t = setup();
    await seedAcme(t);
    const { inviteId, token } = await invite(t, "ann", email);
    await revoke(t, "ann", inviteId);
    expect(await t.query(api.membership.invites.preview, { token })).toMatchObject({ email: masked });
  });

  test("a link works for 14 days", async () => {
    const t = setup();
    await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    await mirrorEmail(t, "eve", "eve@acme.test");
    const sentAt = Date.now() + DAY_MS;
    vi.setSystemTime(sentAt);
    const dees = await invite(t, "ann", "dee@acme.test");
    const eves = await invite(t, "ann", "eve@acme.test");
    expect(dees.expiresAt).toBe(sentAt + 14 * DAY_MS);
    vi.setSystemTime(dees.expiresAt - 1);
    expect(await inviteStatus(t, dees.token)).toBe("valid");
    await accept(t, "dee", dees.token);
    expect(await roleOf(t, "dee")).toBe("member");
    vi.setSystemTime(eves.expiresAt);
    expect(await inviteStatus(t, eves.token)).toBe("expired");
    expect(await code(accept(t, "eve", eves.token))).toBe("INVITE_EXPIRED");
  });

  test.each([
    ["with its end cut off", (token: string) => token.slice(0, 10)],
    ["with one character changed", (token: string) => (token.startsWith("a") ? "b" : "a") + token.slice(1)],
  ])("a link %s previews as nothing and cannot be accepted", async (_label, damage) => {
    const t = setup();
    await seedAcme(t);
    const { token } = await invite(t, "ann", "dee@acme.test");
    expect(await t.query(api.membership.invites.preview, { token: damage(token) })).toBeNull();
    expect(await code(accept(t, "dee", damage(token)))).toBe("INVITE_INVALID");
  });

  test("only an owner can withdraw an owner's invite", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId, token } = await invite(t, "ann", "dee@acme.test", "owner");
    expect(await code(revoke(t, "bob", inviteId))).toBe("FORBIDDEN");
    await revoke(t, "ann", inviteId);
    expect(await inviteStatus(t, token)).toBe("revoked");
  });

  test("an admin can withdraw an invite a colleague sent", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId, token } = await invite(t, "ann", "dee@acme.test", "admin");
    await revoke(t, "bob", inviteId);
    expect(await inviteStatus(t, token)).toBe("revoked");
  });

  test("a teammate who opens a link someone else used is told so, not that it worked", async () => {
    const t = setup();
    await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const { token } = await invite(t, "ann", "dee@acme.test");
    await accept(t, "dee", token);
    expect(await code(accept(t, "cat", token))).toBe("INVITE_USED");
  });

  test("a used invite stays used when someone tries to withdraw it", async () => {
    const t = setup();
    await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const { inviteId, token } = await invite(t, "ann", "dee@acme.test");
    await accept(t, "dee", token);
    await code(revoke(t, "ann", inviteId));
    expect(await inviteStatus(t, token)).toBe("used");
  });

  test.each([
    ["raises a member to admin", "member", "admin", "admin"],
    ["raises an admin to owner", "admin", "owner", "owner"],
    ["never lowers an admin to member", "admin", "member", "admin"],
  ] as const)("accepting an invite after being seated another way %s", async (_label, seatedAs, invitedAs, expected) => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const { token } = await invite(t, "ann", "dee@acme.test", invitedAs);
    await seat(t, workspaceId, "dee", seatedAs);
    await accept(t, "dee", token);
    expect(await roleOf(t, "dee")).toBe(expected);
  });

  test("someone who comes back holds the role they were invited as, not their old one", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    await mirrorEmail(t, "bob", "bob@acme.test");
    await remove(t, "ann", seats.bob!);
    const { token } = await invite(t, "ann", "bob@acme.test", "member");
    await accept(t, "bob", token);
    expect(await roleOf(t, "bob")).toBe("member");
  });

  test.each([
    ["the person became a platform admin", "FES_PLATFORM_ADMIN_USER_IDS", "dee"],
    ["the address became a platform owner's", "FES_OWNER_EMAILS", "dee@acme.test"],
  ])("a company invite seats nobody once %s", async (_label, variable, value) => {
    const t = setup();
    await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const { token } = await invite(t, "ann", "dee@acme.test");
    vi.stubEnv(variable, value);
    expect(await code(accept(t, "dee", token))).toBe("PLATFORM_ADMIN_EMAIL");
  });
});

describe("the roster", () => {
  test("a plain member can neither change roles nor see or withdraw invites", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const { inviteId } = await invite(t, "bob", "dee@acme.test");
    expect(await code(setRole(t, "cat", seats.cat!, "admin"))).toBe("FORBIDDEN");
    expect(await code(as(t, "cat").query(api.membership.invites.list, {}))).toBe("FORBIDDEN");
    expect(await code(revoke(t, "cat", inviteId))).toBe("FORBIDDEN");
  });

  test(`an owner past the first ${ROSTER_LIMIT} seats still sees their own`, async () => {
    const t = setup();
    const { workspaceId } = await seedWorkspace(t, [["ann", "owner"]]);
    await t.run(async (ctx) => {
      for (let i = 0; i < ROSTER_LIMIT; i += 1) {
        await ctx.db.insert("memberships", {
          workspaceId,
          userId: `seat${i}`,
          email: `seat${i}@acme.test`,
          role: "member",
          status: "active",
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });
    const seen = await roster(t, "ann");
    expect(seen).toHaveLength(ROSTER_LIMIT + 1);
    expect(seen.filter((row) => row.isYou)).toMatchObject([{ userId: "ann", role: "owner" }]);
  });

  test("giving someone the role they already have is not a change", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const before = await t.run((ctx) => ctx.db.get(seats.ann!));
    await setRole(t, "ann", seats.ann!, "owner");
    expect(await t.run((ctx) => ctx.db.get(seats.ann!))).toEqual(before);
  });

  test("a removed seat can be neither changed nor removed again", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    await remove(t, "ann", seats.cat!);
    expect(await code(setRole(t, "ann", seats.cat!, "admin"))).toBe("NOT_FOUND");
    expect(await code(remove(t, "ann", seats.cat!))).toBe("NOT_FOUND");
  });

  test("an owner who was removed does not count as an owner", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, [
      ["ann", "owner"],
      ["eve", "owner"],
    ]);
    await remove(t, "ann", seats.eve!);
    expect(await code(remove(t, "ann", seats.ann!))).toBe("LAST_OWNER");
    expect(await code(setRole(t, "ann", seats.ann!, "member"))).toBe("LAST_OWNER");
  });

  test("an admin can remove another admin", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, [
      ["ann", "owner"],
      ["bob", "admin"],
      ["eve", "admin"],
    ]);
    await remove(t, "bob", seats.eve!);
    expect((await roster(t, "ann")).map((row) => row.userId)).toEqual(["ann", "bob"]);
  });

  test("promoting someone leaves an open offer of a higher role standing", async () => {
    const t = setup();
    const { workspaceId } = await seedWorkspace(t, [
      ["ann", "owner"],
      ["bob", "admin"],
    ]);
    const { token } = await invite(t, "ann", "cat@acme.test", "owner");
    const cats = await seat(t, workspaceId, "cat", "member");
    await setRole(t, "bob", cats, "admin");
    expect(await inviteStatus(t, token)).toBe("valid");
  });

  test("removing someone leaves an invite to an address they never confirmed", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const { token } = await invite(t, "ann", "dee@acme.test");
    await mirrorEmail(t, "cat", "dee@acme.test", { confirmed: false });
    await remove(t, "ann", seats.cat!);
    expect(await inviteStatus(t, token)).toBe("valid");
  });

  test("removing someone withdraws invites to their new address too, and nobody else's", async () => {
    const t = setup();
    const { workspaceId } = await seedWorkspace(t, [["ann", "owner"]]);
    const toOld = await invite(t, "ann", "cat@acme.test");
    const toNew = await invite(t, "ann", "cat.new@acme.test");
    const toDee = await invite(t, "ann", "dee@acme.test");
    const cats = await seat(t, workspaceId, "cat", "member");
    await mirrorEmail(t, "cat", "cat.new@acme.test");
    await remove(t, "ann", cats);
    expect(await inviteStatus(t, toOld.token)).toBe("revoked");
    expect(await inviteStatus(t, toNew.token)).toBe("revoked");
    expect(await inviteStatus(t, toDee.token)).toBe("valid");
  });
});

describe("platform admins", () => {
  /* Ends right after the gate when no Composio key is set. */
  const firstAction = (caller: Pick<T, "action">) => caller.action(api.connectors.sync.refreshIfStale, {});

  test("a first call that is an action opens the platform workspace with them as owner", async () => {
    const t = setup();
    await firstAction(as(t, DAVID));
    expect(await rows(t, "workspaces")).toMatchObject([{ kind: "platform", ownerUserId: DAVID }]);
    expect(await rows(t, "memberships")).toMatchObject([{ userId: DAVID, role: "owner", status: "active" }]);
  });

  test("the second one joins the workspace the first one opened", async () => {
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", `${DAVID},user_other`);
    const t = setup();
    for (const subject of [DAVID, "user_other"]) {
      await mirrorEmail(t, subject, `${subject}@roopairs.test`);
      await firstAction(as(t, subject));
    }
    expect(await rows(t, "workspaces")).toHaveLength(1);
    expect((await rows(t, "memberships")).map((row) => [row.userId, row.role])).toEqual([
      [DAVID, "owner"],
      ["user_other", "owner"],
    ]);
  });

  test("nobody else can be given an owner seat beside them", async () => {
    const t = setup();
    const give = (userId: string) => t.run((ctx) => ensureOwnerSeat(ctx, { userId, email: "zed@elsewhere.test" }));
    expect(await code(give("zed"))).toBe("FORBIDDEN");
    expect(await rows(t, "workspaces")).toEqual([]);
    expect(await rows(t, "memberships")).toEqual([]);
  });

  test("anyone else's first action is refused and seats nobody", async () => {
    const t = setup();
    expect(await code(firstAction(as(t, "zed")))).toBe("NOT_A_MEMBER");
    expect(await code(firstAction(t))).toBe("NOT_SIGNED_IN");
    expect(await rows(t, "memberships")).toEqual([]);
  });

  test("before that first call they are named as an owner of Roopairs but can open no roster", async () => {
    const t = setup();
    expect(await me(t, DAVID)).toMatchObject({
      platformAdmin: true,
      member: { workspaceName: "Roopairs", role: "owner" },
    });
    expect(await code(roster(t, DAVID))).toBe("NOT_A_MEMBER");
    await firstAction(as(t, DAVID));
    expect(await roster(t, DAVID)).toMatchObject([{ userId: DAVID, isYou: true }]);
  });

  test("one with no seat yet sees the platform roster, not themselves on it", async () => {
    const t = setup();
    await seedWorkspace(t, [["user_other", "owner"]], { name: "Roopairs", kind: "platform" });
    expect(await roster(t, DAVID)).toMatchObject([{ userId: "user_other", isYou: false }]);
  });

  test("one who already holds a company seat keeps it and gets no second one", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedWorkspace(t, [[DAVID, "member"]]);
    expect(
      await t.mutation(internal.membership.members.bootstrapOwner, { userId: DAVID, email: "david@roopairs.test" }),
    ).toEqual({ workspaceId, membershipId: seats[DAVID] });
    expect(await rows(t, "memberships")).toHaveLength(1);
  });
});

describe("the platform admin's workspace list", () => {
  const lists = async (t: T) => {
    const admin = as(t, DAVID);
    const { page } = await admin.query(api.membership.admin.listWorkspacesPage, {
      paginationOpts: { numItems: 10, cursor: null },
    });
    return { page, legacy: await admin.query(api.membership.admin.listWorkspaces, {}) };
  };

  test("a workspace saved before kinds existed, with nobody left, reads as an ownerless company", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedWorkspace(t, [["ann", "owner"]]);
    await t.run(async (ctx) => {
      await ctx.db.patch(workspaceId, { kind: undefined });
      await ctx.db.patch(seats.ann!, { status: "removed" });
    });
    const { page, legacy } = await lists(t);
    for (const list of [page, legacy]) {
      expect(list).toMatchObject([{ name: "Acme HVAC", kind: "company", ownerEmail: null, memberCount: 0 }]);
    }
  });

  test("when the first owner stepped down, the current owner is shown", async () => {
    const t = setup();
    const { seats } = await seedWorkspace(t, [
      ["ann", "owner"],
      ["bob", "owner"],
    ]);
    await t.run((ctx) => ctx.db.patch(seats.ann!, { role: "member" }));
    const { page, legacy } = await lists(t);
    for (const list of [page, legacy]) expect(list).toMatchObject([{ ownerEmail: "bob@acme.test", memberCount: 2 }]);
  });

  test("of two owners, the one the workspace names is shown, even when seated later", async () => {
    const t = setup();
    const { workspaceId } = await seedWorkspace(t, [
      ["ann", "owner"],
      ["bob", "owner"],
    ]);
    await t.run((ctx) => ctx.db.patch(workspaceId, { ownerUserId: "bob" }));
    const { page, legacy } = await lists(t);
    for (const list of [page, legacy]) expect(list).toMatchObject([{ ownerEmail: "bob@acme.test" }]);
  });

  test("an owner who left and now runs another workspace is not shown on the one they left", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    await t.run((ctx) => ctx.db.patch(seats.ann!, { status: "removed" }));
    await seedWorkspace(t, [["ann", "owner"]], { name: "Beta Refrigeration" });
    const { page, legacy } = await lists(t);
    for (const list of [page, legacy]) {
      expect(list).toContainEqual(expect.objectContaining({ name: "Acme HVAC", ownerEmail: null, memberCount: 2 }));
    }
  });
});

describe("the gate on HTTP routes", () => {
  test("a failure is never answered as if access was refused", async () => {
    const failingWith = (error: unknown) =>
      ({ auth: { getUserIdentity: () => Promise.reject(error) } }) as unknown as ActionCtx;
    const outage = new Error("The sign-in service is down");
    await expect(httpAccessDenied(failingWith(outage))).rejects.toBe(outage);
    const unrelated = new ConvexError({ code: "RATE_LIMITED", message: "Slow down." });
    await expect(httpAccessDenied(failingWith(unrelated))).rejects.toBe(unrelated);
  });
});

describe("the Clerk mirror", () => {
  test("a member is labelled from their seat until the mirror knows better", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    await t.run((ctx) => ctx.db.patch(seats.cat!, { name: "Cat" }));
    const label = () => t.run((ctx) => profileFor(ctx, identity("cat")));
    expect(await label()).toEqual({ email: "cat@acme.test", name: "Cat" });
    await mirrorEmail(t, "cat", "cat.new@acme.test");
    expect(await label()).toEqual({ email: "cat.new@acme.test", name: "Cat" });
  });
});

describe("a turn that starts after access ended", () => {
  type Reply = Pick<Doc<"messages">, "userId" | "status" | "phases">;

  /** Starts Cat's turn, though Cat holds no seat, and returns what `reply` became. */
  async function startCatsTurn(t: T, reply: Reply, queued?: string) {
    const messageId = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: reply.userId, title: "Cooler", createdAt: 1, updatedAt: 1 });
      if (queued) {
        await ctx.db.insert("queuedMessages", { threadId, userId: reply.userId, content: queued, createdAt: 2 });
      }
      return await ctx.db.insert("messages", {
        ...reply,
        threadId,
        role: "assistant",
        content: "Check the condenser fan.",
        streamId: "stream-1",
        createdAt: 1,
        updatedAt: 1,
      });
    });
    const mayRun = await t.mutation(internal.membership.turnAccess.endTurnIfAccessLost, {
      streamId: "stream-1",
      userId: "cat",
    });
    expect(mayRun).toBe(false);
    return await t.run((ctx) => ctx.db.get(messageId));
  }

  test("a reply still being written ends with the notice and drops the steps left running", async () => {
    const done = { kind: "search", query: "fan motor", sources: 3 } as const;
    const running = { kind: "search", query: "condenser", sources: 0, pending: true } as const;
    expect(
      await startCatsTurn(setup(), { userId: "cat", status: "searching", phases: [done, running] }),
    ).toMatchObject({ status: "complete", content: ACCESS_ENDED_NOTICE, phases: [done] });
  });

  test("a message waiting behind it is sent on, not left in the queue", async () => {
    vi.useFakeTimers(); // The turn it starts is only scheduled here, never run.
    const t = setup();
    streaming.register(t);
    await startCatsTurn(t, { userId: "cat", status: "streaming" }, "And the evaporator?");
    expect(await rows(t, "queuedMessages")).toEqual([]);
    expect(await rows(t, "messages")).toContainEqual(
      expect.objectContaining({ role: "user", content: "And the evaporator?" }),
    );
  });

  test.each([
    ["a reply that already finished", { userId: "cat", status: "complete" }],
    ["someone else's reply", { userId: "bob", status: "streaming" }],
  ] as const)("leaves %s alone", async (_label, reply) => {
    expect(await startCatsTurn(setup(), reply)).toMatchObject({ ...reply, content: "Check the condenser fan." });
  });

  test("a chat is named only while it exists and its owner has access", async () => {
    const t = setup();
    await seedAcme(t);
    const mayName = (threadId: Id<"threads">) =>
      t.query(internal.membership.turnAccess.threadOwnerStillAllowed, { threadId });
    const [cats, zeds] = await t.run((ctx) =>
      Promise.all(
        ["cat", "zed"].map((userId) => ctx.db.insert("threads", { userId, title: "Cooler", createdAt: 1, updatedAt: 1 })),
      ),
    );
    expect(await mayName(cats!)).toBe(true);
    expect(await mayName(zeds!)).toBe(false);
    await t.run((ctx) => ctx.db.delete(cats!));
    expect(await mayName(cats!)).toBe(false);
  });
});
