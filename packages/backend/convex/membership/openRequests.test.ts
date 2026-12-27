/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import { activateSeat } from "./guard";
import { hashInviteToken, newInviteToken } from "./invites";
import { takeOffer } from "./invites.fixtures";

/* Someone who has asked for beta access and then joins by invite isn't waiting
   any more, so their request closes when they get the seat. */

const modules = import.meta.glob("/convex/**/*.ts");
const { me, requestAccess, listRequests, decideRequest } = api.membership.access;

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const ISSUER = "https://test.fes.ai";
const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

/** Sam's confirmed address, as Clerk tells us. */
async function samUses(t: T, primaryEmail: string) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject: "sam",
    primaryEmail,
    primaryEmailVerified: true,
    deleted: false,
    eventAt: Date.now(),
  });
}

async function start() {
  const t = setup();
  await samUses(t, "sam@team.test");
  await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "ann",
      createdAt: Date.now(),
      kind: "company",
    });
    await activateSeat(ctx, { workspaceId, userId: "ann", email: "ann@team.test", role: "owner" });
  });
  return { t, sam: as(t, "sam"), staff: as(t, "staff") };
}

/** Ann invites Sam's address, and Sam accepts. */
async function joinByInvite(t: T) {
  const token = newInviteToken();
  const tokenHash = await hashInviteToken(token);
  await t.run(async (ctx) => {
    const workspace = await ctx.db.query("workspaces").first();
    await ctx.db.insert("invites", {
      workspaceId: workspace!._id,
      email: "sam@team.test",
      role: "member",
      tokenHash,
      invitedBy: "ann",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    });
  });
  await as(t, "sam").mutation(api.membership.invites.accept, { token });
}

async function removeSam(t: T) {
  const team = await as(t, "ann").query(api.membership.members.list, {});
  const { membershipId } = team.find((row) => row.userId === "sam")!;
  await as(t, "ann").mutation(api.membership.members.remove, { membershipId });
}

const waiting = async (t: T) =>
  (await as(t, "staff").query(listRequests, { status: "pending" })).map((row) => row.name);

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "staff");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("joining by invite closes the request they had open, and leaves an earlier refusal alone", async () => {
  const { t, sam, staff } = await start();
  const refused = await sam.mutation(requestAccess, { name: "Sam" });
  await staff.mutation(decideRequest, { requestId: refused.requestId, decision: "deny" });
  const open = await sam.mutation(requestAccess, { name: "Sam", company: "Acme HVAC" });
  expect(await waiting(t)).toEqual(["Sam"]);

  await joinByInvite(t);

  expect(await waiting(t)).toEqual([]);
  expect(await staff.query(listRequests, { status: "approved" })).toMatchObject([
    { requestId: open.requestId, decidedAt: expect.any(Number) },
  ]);
  expect(await staff.query(listRequests, { status: "denied" })).toMatchObject([{ requestId: refused.requestId }]);
});

test("a request that closes by joining has the date they joined, and nobody's name on the decision", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { t, sam } = await start();
  const { requestId } = await sam.mutation(requestAccess, { name: "Sam" });
  vi.advanceTimersByTime(3 * 86_400_000);
  await joinByInvite(t);

  const closed = await t.run((ctx) => ctx.db.get(requestId));
  expect(closed).toMatchObject({ status: "approved", decidedAt: Date.now() });
  expect(closed).not.toHaveProperty("decidedBy");
});

test("becoming one of our own staff closes theirs too", async () => {
  const { t, sam } = await start();
  await sam.mutation(requestAccess, { name: "Sam" });
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "staff,sam");
  await t.mutation(internal.membership.members.bootstrapOwner, { userId: "sam", email: "sam@team.test" });
  expect(await waiting(t)).toEqual([]);
});

test("after their access ends, only asking again puts them back on the list", async () => {
  const { t, sam } = await start();
  const first = await sam.mutation(requestAccess, { name: "Sam", company: "Acme HVAC" });
  await joinByInvite(t);
  await removeSam(t);
  expect(await waiting(t)).toEqual([]);

  const again = await sam.mutation(requestAccess, { name: "Sam" });
  expect(again.requestId).not.toBe(first.requestId);
  expect(await waiting(t)).toEqual(["Sam"]);
  expect((await sam.query(me, {})).pendingRequest).toMatchObject({ status: "pending" });
});

test("coming back to a workspace closes what they asked for in between", async () => {
  const { t, sam } = await start();
  await joinByInvite(t);
  await removeSam(t);
  await sam.mutation(requestAccess, { name: "Sam" });
  expect(await waiting(t)).toEqual(["Sam"]);

  await joinByInvite(t);
  expect(await waiting(t)).toEqual([]);
});

test("letting them in through one request closes the other one they had open", async () => {
  const { t, staff } = await start();
  // Before a request followed its owner to a new address, each address could have one.
  const [older, newer] = await t.run(async (ctx) => {
    const request = { userId: "sam", name: "Sam", status: "pending" as const, createdAt: Date.now() };
    return [
      await ctx.db.insert("accessRequests", { ...request, email: "sam@old.test" }),
      await ctx.db.insert("accessRequests", { ...request, email: "sam@team.test" }),
    ];
  });
  await staff.mutation(decideRequest, { requestId: newer, decision: "approve" });
  await takeOffer(t, "sam");

  expect(await t.run((ctx) => Promise.all([ctx.db.get(older), ctx.db.get(newer)]))).toMatchObject([
    { status: "approved", decidedAt: expect.any(Number) },
    { status: "approved", decidedAt: expect.any(Number), decidedBy: "staff" },
  ]);
  expect(await t.run((ctx) => ctx.db.get(older))).not.toHaveProperty("decidedBy");
});

test("asked again from another address, then joined with the one refused before: the refusal doesn't come back", async () => {
  const { t, sam, staff } = await start();
  const refused = await sam.mutation(requestAccess, { name: "Sam" });
  await staff.mutation(decideRequest, { requestId: refused.requestId, decision: "deny" });
  await samUses(t, "sam@home.test");
  await sam.mutation(requestAccess, { name: "Sam" });
  await samUses(t, "sam@team.test");

  await joinByInvite(t);
  await removeSam(t);

  expect((await sam.query(me, {})).pendingRequest).toMatchObject({ status: "approved" });
});

test("a refusal stays with the address it was for, so someone who joined with another can ask again later", async () => {
  const { t, sam, staff } = await start();
  await samUses(t, "sam@home.test");
  const refused = await sam.mutation(requestAccess, { name: "Sam" });
  await staff.mutation(decideRequest, { requestId: refused.requestId, decision: "deny" });
  await samUses(t, "sam@team.test");

  await joinByInvite(t);
  await removeSam(t);

  expect((await sam.query(me, {})).pendingRequest).toBeNull();
});

test("a seat with no address on file, which our own staff can have, leaves the request's address alone", async () => {
  const { t, sam, staff } = await start();
  await sam.mutation(requestAccess, { name: "Sam" });
  await t.run(async (ctx) => {
    const workspace = await ctx.db.query("workspaces").first();
    await activateSeat(ctx, { workspaceId: workspace!._id, userId: "sam", email: "", role: "owner" });
  });
  expect(await staff.query(listRequests, { status: "approved" })).toMatchObject([{ email: "sam@team.test" }]);
});

test("a request from before asking needed an account closes by its address, and nobody else's does", async () => {
  const { t } = await start();
  await t.run(async (ctx) => {
    const request = { status: "pending" as const, createdAt: Date.now() };
    await ctx.db.insert("accessRequests", { ...request, name: "Sam, no account", email: "sam@team.test" });
    await ctx.db.insert("accessRequests", { ...request, name: "Pat, no account", email: "pat@team.test" });
    // Dee asked while the address was hers.
    await ctx.db.insert("accessRequests", { ...request, name: "Dee", email: "sam@team.test", userId: "dee" });
  });

  await joinByInvite(t);

  expect((await waiting(t)).sort()).toEqual(["Dee", "Pat, no account"]);
});
