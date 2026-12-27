/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { activateSeat } from "./guard";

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

/** Ends Sam's seat from the Team page. Returns when it ended. */
async function endSamsSeat(t: T, by: string): Promise<number> {
  const endedAt = minuteLater();
  const team = await as(t, by).query(api.membership.members.list, {});
  const { membershipId } = team.find((row) => row.userId === "sam")!;
  await as(t, by).mutation(api.membership.members.remove, { membershipId });
  return endedAt;
}

async function start() {
  const t = setup();
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject: "sam",
    primaryEmail: "sam@team.test",
    primaryEmailVerified: true,
    deleted: false,
    eventAt: Date.now(),
  });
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
