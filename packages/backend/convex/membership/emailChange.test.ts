/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import { hashInviteToken, newInviteToken } from "./invites";
import { takeOffer } from "./invites.fixtures";

/* An account keeps its Clerk id when its address changes. So a beta request
   follows the person who sent it, and an address a teammate no longer uses
   is free for the next person who gets it. */

const modules = import.meta.glob("/convex/**/*.ts");

const ISSUER = "https://test.fes.ai";
const person = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code === undefined ? `UNCODED: ${(error as Error).message}` : String(data.code);
  }
  return undefined;
}

/** Pretend Clerk's webhook just reported this as the account's address. */
async function useAddress(t: T, subject: string, email: string, verified = true) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    primaryEmailVerified: verified,
    deleted: false,
    eventAt: Date.now(),
  });
}

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "staff");
  vi.stubEnv("FES_OWNER_EMAILS", "staff@roopairs.test");
});
afterEach(() => vi.unstubAllEnvs());

describe("changing address while waiting for beta access", () => {
  const { me, requestAccess, listRequests, decideRequest } = api.membership.access;

  async function askThenChange(t: T) {
    const pat = t.withIdentity(person("pat"));
    await useAddress(t, "pat", "pat.old@shop.test");
    const { requestId } = await pat.mutation(requestAccess, { name: "Pat", company: "Shop HVAC" });
    await useAddress(t, "pat", "pat.new@shop.test");
    return { pat, staff: t.withIdentity(person("staff")), requestId };
  }

  test("they still see that they are waiting", async () => {
    const { pat } = await askThenChange(setup());
    expect((await pat.query(me, {})).pendingRequest).toMatchObject({ status: "pending" });
  });

  test("our staff see the address they use now, and approving seats them with it", async () => {
    const t = setup();
    const { pat, staff, requestId } = await askThenChange(t);
    expect(await staff.query(listRequests, { status: "pending" })).toMatchObject([
      { requestId, email: "pat.new@shop.test" },
    ]);

    await staff.mutation(decideRequest, { requestId, decision: "approve" });
    await takeOffer(t, "pat");

    expect((await pat.query(me, {})).member).toMatchObject({ workspaceName: "Shop HVAC", role: "owner" });
    const seats = await t.run((ctx) => ctx.db.query("memberships").collect());
    expect(seats).toMatchObject([{ userId: "pat", email: "pat.new@shop.test", status: "active" }]);
  });

  test("asking again updates the request they have, address included", async () => {
    const t = setup();
    const { pat, requestId } = await askThenChange(t);
    expect((await pat.mutation(requestAccess, { name: "Pat Lee" })).requestId).toBe(requestId);
    const requests = await t.run((ctx) => ctx.db.query("accessRequests").collect());
    expect(requests).toMatchObject([{ name: "Pat Lee", company: "Shop HVAC", email: "pat.new@shop.test" }]);
  });

  test("an address kept for our staff can't be approved, even when it came later", async () => {
    const t = setup();
    const { staff, requestId } = await askThenChange(t);
    await useAddress(t, "pat", "staff@roopairs.test");
    expect(await code(staff.mutation(decideRequest, { requestId, decision: "approve" }))).toBe("PLATFORM_ADMIN_EMAIL");
    expect(await t.run((ctx) => ctx.db.query("workspaces").collect())).toEqual([]);
  });

  test("nor can one asked for with such an address, once they have moved off it", async () => {
    const t = setup();
    const pat = t.withIdentity(person("pat"));
    await useAddress(t, "pat", "staff@roopairs.test");
    const { requestId } = await pat.mutation(requestAccess, { name: "Pat", company: "Shop HVAC" });
    await useAddress(t, "pat", "pat.new@shop.test");
    const approval = t.withIdentity(person("staff")).mutation(decideRequest, { requestId, decision: "approve" });
    expect(await code(approval)).toBe("PLATFORM_ADMIN_EMAIL");
  });

  test("refused at the address they use now, they are told so, and our staff still see that address", async () => {
    const { pat, staff, requestId } = await askThenChange(setup());
    await staff.mutation(decideRequest, { requestId, decision: "deny" });
    expect((await pat.query(me, {})).pendingRequest).toMatchObject({ status: "denied" });
    expect(await staff.query(listRequests, { status: "denied" })).toMatchObject([
      { requestId, email: "pat.new@shop.test" },
    ]);
  });

  test("a refusal at one address is still there after another at a second one", async () => {
    const t = setup();
    const { pat, staff, requestId } = await askThenChange(t);
    await staff.mutation(decideRequest, { requestId, decision: "deny" });
    await useAddress(t, "pat", "pat.old@shop.test");
    const again = await pat.mutation(requestAccess, { name: "Pat" });
    await staff.mutation(decideRequest, { requestId: again.requestId, decision: "deny" });

    await useAddress(t, "pat", "pat.new@shop.test");
    expect((await pat.query(me, {})).pendingRequest).toMatchObject({ status: "denied" });
  });

  test("asking again after a refusal, then changing address, they still see that they are waiting", async () => {
    const t = setup();
    const { pat, staff, requestId } = await askThenChange(t);
    await staff.mutation(decideRequest, { requestId, decision: "deny" });
    await useAddress(t, "pat", "pat.home@shop.test");
    await pat.mutation(requestAccess, { name: "Pat" });
    await useAddress(t, "pat", "pat.third@shop.test");
    expect((await pat.query(me, {})).pendingRequest).toMatchObject({ status: "pending" });
  });

  test("our staff see the confirmed address while one is waiting, and the one they decided on after that", async () => {
    const t = setup();
    const { staff, requestId } = await askThenChange(t);
    await useAddress(t, "pat", "pat.typo@shop.test", false);
    expect(await staff.query(listRequests, { status: "pending" })).toMatchObject([{ email: "pat.old@shop.test" }]);

    await useAddress(t, "pat", "pat.new@shop.test");
    await staff.mutation(decideRequest, { requestId, decision: "approve" });
    await useAddress(t, "pat", "pat.home@shop.test");
    expect(await staff.query(listRequests, { status: "invited" })).toMatchObject([{ email: "pat.new@shop.test" }]);
  });

  test("a refusal stays with the address it was for, so they can ask from the new one", async () => {
    const t = setup();
    const { pat, staff, requestId } = await askThenChange(t);
    await useAddress(t, "pat", "pat.old@shop.test");
    await staff.mutation(decideRequest, { requestId, decision: "deny" });
    expect((await pat.query(me, {})).pendingRequest).toMatchObject({ status: "denied" });

    await useAddress(t, "pat", "pat.new@shop.test");
    expect((await pat.query(me, {})).pendingRequest).toBeNull();
    expect((await pat.mutation(requestAccess, { name: "Pat" })).requestId).not.toBe(requestId);
  });
});

describe("an address a teammate has stopped using", () => {
  /** Ann owns Acme. Bob joined as office@acme.test. */
  async function seedAcme(t: T) {
    await t.run(async (ctx) => {
      const now = Date.now();
      const workspaceId = await ctx.db.insert("workspaces", {
        name: "Acme HVAC", ownerUserId: "ann", createdAt: now, kind: "company",
      });
      for (const [userId, email, role] of [
        ["ann", "ann@acme.test", "owner"],
        ["bob", "office@acme.test", "admin"],
      ] as const) {
        await ctx.db.insert("memberships", {
          workspaceId, userId, email, role, status: "active", createdAt: now, updatedAt: now,
        });
      }
      await ctx.db.insert("threads", { userId: "bob", title: "Bob's chat", createdAt: now, updatedAt: now });
    });
    await useAddress(t, "ann", "ann@acme.test");
    await useAddress(t, "bob", "office@acme.test");
  }

  /** Invites office@acme.test and accepts as this account. */
  async function joinAsOffice(t: T, subject: string) {
    const { inviteUrl } = await t
      .withIdentity(person("ann"))
      .mutation(api.membership.invites.create, { email: "office@acme.test", role: "member" });
    await useAddress(t, subject, "office@acme.test");
    const token = inviteUrl.split("/invite/")[1]!;
    return await t.withIdentity(person(subject)).mutation(api.membership.invites.accept, { token });
  }

  const chats = async (t: T, subject: string) =>
    (await t.withIdentity(person(subject)).query(api.threads.listForCurrentUser, {})).map(
      (thread: { title: string }) => thread.title,
    );

  test("goes to someone new, who gets a seat of their own and nothing of the teammate's", async () => {
    const t = setup();
    await seedAcme(t);
    await useAddress(t, "bob", "bob@acme.test");
    await joinAsOffice(t, "cy");

    const roster = await t.withIdentity(person("ann")).query(api.membership.members.list, {});
    expect(roster.map((row) => [row.userId, row.email, row.role])).toEqual([
      ["ann", "ann@acme.test", "owner"],
      ["bob", "bob@acme.test", "admin"],
      ["cy", "office@acme.test", "member"],
    ]);
    expect(await chats(t, "cy")).toEqual([]);
    expect(await chats(t, "bob")).toEqual(["Bob's chat"]);
  });

  /** Two admin links to one address, as inviting it twice left them. */
  async function twoLinks(t: T) {
    const { inviteUrl } = await t
      .withIdentity(person("ann"))
      .mutation(api.membership.invites.create, { email: "new@acme.test", role: "admin" });
    const spare = newInviteToken();
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...invite } = (await ctx.db.query("invites").first())!;
      await ctx.db.insert("invites", { ...invite, tokenHash: await hashInviteToken(spare) });
    });
    return { used: inviteUrl.split("/invite/")[1]!, spare };
  }

  test("a second link the teammate never used does not seat whoever gets the address", async () => {
    const t = setup();
    await seedAcme(t);
    const { used, spare } = await twoLinks(t);
    await useAddress(t, "eve", "new@acme.test");
    await t.withIdentity(person("eve")).mutation(api.membership.invites.accept, { token: used });

    await useAddress(t, "eve", "eve@acme.test");
    await useAddress(t, "cy", "new@acme.test");
    const opened = t.withIdentity(person("cy")).mutation(api.membership.invites.accept, { token: spare });
    expect(await code(opened)).toBe("INVITE_REVOKED");
  });

  test("nor does a link sent to someone our staff then let in", async () => {
    const t = setup();
    await seedAcme(t);
    const { used: first, spare } = await twoLinks(t);
    await useAddress(t, "eve", "new@acme.test");
    const { requestAccess, decideRequest } = api.membership.access;
    const { requestId } = await t.withIdentity(person("eve")).mutation(requestAccess, { name: "Eve" });
    const workspaceId = (await t.run((ctx) => ctx.db.query("workspaces").first()))!._id;
    await t.withIdentity(person("staff")).mutation(decideRequest, {
      requestId, decision: "approve", placement: { kind: "existing_workspace", workspaceId, role: "member" },
    });
    await takeOffer(t, "eve");

    await useAddress(t, "eve", "eve@acme.test");
    await useAddress(t, "cy", "new@acme.test");
    const opened = (token: string) =>
      code(t.withIdentity(person("cy")).mutation(api.membership.invites.accept, { token }));
    expect([await opened(first), await opened(spare)]).toEqual(["INVITE_REVOKED", "INVITE_USED"]);
  });

  test("stays taken until their new address is confirmed", async () => {
    const t = setup();
    await seedAcme(t);
    await useAddress(t, "bob", "bob@acme.test", false);
    expect(await code(joinAsOffice(t, "cy"))).toBe("ALREADY_A_MEMBER");
  });

  test("stays taken while anyone who joined with it may still use it", async () => {
    const t = setup();
    await seedAcme(t);
    await useAddress(t, "bob", "bob@acme.test");
    await joinAsOffice(t, "cy");
    expect(await code(joinAsOffice(t, "dee"))).toBe("ALREADY_A_MEMBER");
  });
});

test("two of our staff can each have a seat before Clerk has reported their addresses", async () => {
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "staff,staff2");
  const t = setup();
  for (const subject of ["staff", "staff2"]) {
    await t.withIdentity(person(subject)).mutation(api.threads.purgeIncognito, {});
  }
  const seats = await t.run((ctx) => ctx.db.query("memberships").collect());
  expect(seats).toMatchObject([
    { userId: "staff", email: "", role: "owner" },
    { userId: "staff2", email: "", role: "owner" },
  ]);
});
