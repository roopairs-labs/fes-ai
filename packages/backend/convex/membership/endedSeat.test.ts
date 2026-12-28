/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { activateSeat } from "./guard";
import { takeOffer } from "./invites.fixtures";

/* Someone whose seat ended is told which workspace it was, until they ask for
   access again. It reads the same whether an admin removed them or they left:
   we don't record which. */

const modules = import.meta.glob("/convex/**/*.ts");
const { me, requestAccess, listRequests, decideRequest } = api.membership.access;

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const ISSUER = "https://test.fes.ai";
const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

function minuteLater(): number {
  vi.setSystemTime(Date.now() + 60_000);
  return Date.now();
}

/** A seat, the way accepting an invite gives one. */
async function join(t: T, workspaceId: Id<"workspaces">, userId: string, role: "owner" | "member" = "member") {
  minuteLater();
  await t.run((ctx) => activateSeat(ctx, { workspaceId, userId, email: `${userId}@team.test`, role }));
}

async function company(t: T, name: string, owner: string): Promise<Id<"workspaces">> {
  const workspaceId = await t.run((ctx) =>
    ctx.db.insert("workspaces", { name, ownerUserId: owner, createdAt: Date.now(), kind: "company" }),
  );
  await join(t, workspaceId, owner, "owner");
  return workspaceId;
}

/** Ends someone's seat from the Team page. Returns when it ended. */
async function endSeat(t: T, by: string, userId: string): Promise<number> {
  const endedAt = minuteLater();
  const team = await as(t, by).query(api.membership.members.list, {});
  const { membershipId } = team.find((row) => row.userId === userId)!;
  await as(t, by).mutation(api.membership.members.remove, { membershipId });
  return endedAt;
}
const endSamsSeat = (t: T, by: string) => endSeat(t, by, "sam");

/** Sam's confirmed address, as Clerk tells us. */
async function samUses(t: T, primaryEmail: string) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject: "sam",
    primaryEmail,
    primaryEmailVerified: true,
    deleted: false,
    eventAt: minuteLater(),
  });
}

/** A request from Sam that nobody has answered, or one with the answer it got. */
const oldRequest = (t: T, email: string, status: "pending" | "approved") =>
  t.run((ctx) =>
    ctx.db.insert("accessRequests", { userId: "sam", name: "Sam", email, status, createdAt: Date.now() }),
  );

async function start() {
  const t = setup();
  await samUses(t, "sam@team.test");
  const acme = await company(t, "Acme HVAC", "ann");
  return { t, acme, sam: as(t, "sam"), staff: as(t, "staff") };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "staff");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test.each([
  ["removed by the owner", "ann"],
  ["left on their own", "sam"],
])("%s: told which workspace it was and when it ended", async (_how, by) => {
  const { t, acme, sam } = await start();
  await join(t, acme, "sam");
  const endedAt = await endSamsSeat(t, by);
  expect(await sam.query(me, {})).toMatchObject({
    signedIn: true,
    member: null,
    endedSeat: { workspaceName: "Acme HVAC", endedAt },
  });
});

test("nothing to tell someone signed out, new or with a seat, here or elsewhere", async () => {
  const { t, acme, sam } = await start();
  expect((await t.query(me, {})).endedSeat).toBeNull();
  expect((await sam.query(me, {})).endedSeat).toBeNull();
  await join(t, acme, "sam");
  expect((await sam.query(me, {})).endedSeat).toBeNull();
  await endSamsSeat(t, "ann");
  await join(t, await company(t, "Beta Refrigeration", "gus"), "sam");
  expect(await sam.query(me, {})).toMatchObject({
    member: { workspaceName: "Beta Refrigeration" },
    endedSeat: null,
  });
});

test("asking again puts them back in line, and a refusal is still a refusal", async () => {
  const { t, acme, sam, staff } = await start();
  await join(t, acme, "sam");
  await endSamsSeat(t, "ann");
  minuteLater();
  const { requestId } = await sam.mutation(requestAccess, { name: "Sam" });
  expect(await sam.query(me, {})).toMatchObject({ endedSeat: null, pendingRequest: { status: "pending" } });

  await staff.mutation(decideRequest, { requestId, decision: "deny" });
  expect(await sam.query(me, {})).toMatchObject({ endedSeat: null, pendingRequest: { status: "denied" } });
});

test("a request left open from before they joined counts once they ask again", async () => {
  const { t, acme, sam, staff } = await start();
  const createdAt = Date.now();
  await join(t, acme, "sam");
  const requestId = await t.run((ctx) =>
    ctx.db.insert("accessRequests", {
      userId: "sam",
      email: "sam@team.test",
      name: "Sam",
      company: "Acme",
      status: "pending",
      createdAt,
    }),
  );
  await endSamsSeat(t, "ann");
  expect((await sam.query(me, {})).endedSeat).toMatchObject({ workspaceName: "Acme HVAC" });

  const askedAt = minuteLater();
  await sam.mutation(requestAccess, { name: "Sam" });
  expect(await sam.query(me, {})).toMatchObject({
    endedSeat: null,
    pendingRequest: { status: "pending", createdAt: askedAt },
  });
  expect(await staff.query(listRequests, { status: "pending" })).toMatchObject([
    { requestId, company: "Acme", createdAt: askedAt },
  ]);
});

test("asking again counts when an older request, from another address, is the one still waiting", async () => {
  const { t, acme, sam } = await start();
  await oldRequest(t, "sam@old.test", "pending");
  await oldRequest(t, "sam@team.test", "approved");
  await join(t, acme, "sam");
  await endSamsSeat(t, "ann");
  await samUses(t, "sam@old.test");
  expect((await sam.query(me, {})).endedSeat).toMatchObject({ workspaceName: "Acme HVAC" });

  const askedAt = minuteLater();
  await sam.mutation(requestAccess, { name: "Sam" });
  minuteLater();
  await sam.mutation(requestAccess, { name: "Sam", company: "Acme" });
  expect(await sam.query(me, {})).toMatchObject({
    endedSeat: null,
    pendingRequest: { status: "pending", createdAt: askedAt },
  });
});

test("let in through a request, removed, asks again: waiting like anyone else", async () => {
  const { t, acme, sam, staff } = await start();
  const { requestId } = await sam.mutation(requestAccess, { name: "Sam" });
  minuteLater();
  await staff.mutation(decideRequest, {
    requestId,
    decision: "approve",
    placement: { kind: "existing_workspace", workspaceId: acme, role: "member" },
  });
  await takeOffer(t, "sam");
  await endSamsSeat(t, "ann");
  expect((await sam.query(me, {})).endedSeat).toMatchObject({ workspaceName: "Acme HVAC" });

  minuteLater();
  await sam.mutation(requestAccess, { name: "Sam" });
  expect(await sam.query(me, {})).toMatchObject({ endedSeat: null, pendingRequest: { status: "pending" } });
});

test("an old request refused before the seat ended changes nothing, and one refused after it is the answer they see", async () => {
  const { t, acme, sam, staff } = await start();
  await join(t, acme, "sam");
  const first = await oldRequest(t, "sam@team.test", "pending");
  minuteLater();
  await staff.mutation(decideRequest, { requestId: first, decision: "deny" });
  const second = await oldRequest(t, "sam@team.test", "pending");
  await endSamsSeat(t, "ann");
  expect((await sam.query(me, {})).endedSeat).toMatchObject({ workspaceName: "Acme HVAC" });

  minuteLater();
  await staff.mutation(decideRequest, { requestId: second, decision: "deny" });
  expect(await sam.query(me, {})).toMatchObject({ endedSeat: null, pendingRequest: { status: "denied" } });
});

test("our own staff are never told, even after their seat was removed", async () => {
  const { t, staff } = await start();
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "staff,boss");
  for (const userId of ["staff", "boss"]) {
    await t.mutation(internal.membership.members.bootstrapOwner, { userId, email: `${userId}@roopairs.test` });
  }
  await endSeat(t, "boss", "staff");
  expect(await staff.query(me, {})).toMatchObject({ member: { role: "owner" }, endedSeat: null });
});

test("a workspace that is gone has no name to give", async () => {
  const { t, acme, sam } = await start();
  await join(t, acme, "sam");
  await endSamsSeat(t, "ann");
  await t.run((ctx) => ctx.db.delete(acme));
  expect(await sam.query(me, {})).toMatchObject({ signedIn: true, member: null, endedSeat: null });
});

test("asking twice while waiting keeps the date of the first ask", async () => {
  const { sam } = await start();
  const askedAt = minuteLater();
  await sam.mutation(requestAccess, { name: "Sam" });
  minuteLater();
  await sam.mutation(requestAccess, { name: "Sam", company: "Acme" });
  expect((await sam.query(me, {})).pendingRequest).toEqual({ status: "pending", createdAt: askedAt });
});

test("after several seats, the one that ended last counts", async () => {
  const { t, acme, sam } = await start();
  const beta = await company(t, "Beta Refrigeration", "gus");
  await join(t, acme, "sam");
  await endSamsSeat(t, "ann");
  await join(t, beta, "sam");
  await endSamsSeat(t, "gus");
  expect((await sam.query(me, {})).endedSeat).toMatchObject({ workspaceName: "Beta Refrigeration" });

  // Acme's seat is the older row, and it is used again.
  await join(t, acme, "sam");
  await endSamsSeat(t, "ann");
  expect((await sam.query(me, {})).endedSeat).toMatchObject({ workspaceName: "Acme HVAC" });
});

/* Our staff decide on every request. When someone was the last one out of a
   workspace they owned, the request says so, so they aren't given a new one. */

/** Asks for access as `who` and gives back what our staff are told about it. */
async function askedAs(t: T, who: string) {
  await as(t, who).mutation(requestAccess, { name: who });
  const rows = await as(t, "staff").query(listRequests, { status: "pending" });
  return rows.find((row) => row.name === who)!;
}

/** A workspace that only sam was in, as its owner, until sam left. */
async function leftBehind(t: T, name = "Sam's Diner") {
  const workspaceId = await company(t, name, "sam");
  await endSamsSeat(t, "sam");
  return workspaceId;
}

test("the last one out of a workspace they owned: our staff are told which, and letting them in gives it back", async () => {
  const { t, sam, staff } = await start();
  const workspaceId = await leftBehind(t);
  const { requestId, leftEmpty } = await askedAs(t, "sam");
  expect(leftEmpty).toEqual({ workspaceId, name: "Sam's Diner" });
  // Being told so lets nobody in.
  expect((await sam.query(me, {})).member).toBeNull();

  const placement = { kind: "existing_workspace" as const, workspaceId, role: "admin" as const };
  await staff.mutation(decideRequest, { requestId, decision: "approve", placement });
  await takeOffer(t, "sam");
  expect((await sam.query(me, {})).member).toMatchObject({ workspaceId, role: "admin" });
  expect(await staff.query(listRequests, {})).toMatchObject([{ requestId, status: "approved", leftEmpty: null }]);
});

test("nothing is said about a workspace for someone who never had one, or wasn't its owner", async () => {
  const { t, acme } = await start();
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
  await join(t, acme, "sam");
  await endSamsSeat(t, "sam");
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
});

test("an owner who was removed isn't offered the workspace, also once the one who removed them has left it", async () => {
  const { t, acme } = await start();
  await join(t, acme, "sam", "owner");
  await endSamsSeat(t, "ann");
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
  await endSeat(t, "ann", "ann");
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
});

test("nor is one offered that someone else has joined since, whether they're still there or not", async () => {
  const { t } = await start();
  const workspaceId = await leftBehind(t);
  await join(t, workspaceId, "cat", "owner");
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
  await endSeat(t, "cat", "cat");
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
});

test("nor one they had before the last workspace they were in", async () => {
  const { t, acme } = await start();
  await leftBehind(t);
  await join(t, acme, "sam");
  await endSamsSeat(t, "ann");
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
});

test.each(["platform", "personal"] as const)("nor a %s one, which nobody can be added to", async (kind) => {
  const { t } = await start();
  const workspaceId = await leftBehind(t);
  await t.run((ctx) => ctx.db.patch(workspaceId, { kind }));
  expect((await askedAs(t, "sam")).leftEmpty).toBeNull();
});
