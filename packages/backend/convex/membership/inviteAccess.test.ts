/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { hashInviteToken, MAX_OPEN_INVITES, newInviteToken, RESEND_WAIT_MS } from "./invites";
import {
  accept,
  approve,
  as,
  code,
  DAY_MS,
  invite,
  linkIn,
  listed,
  mail,
  me,
  mirror,
  oldInvite,
  pass,
  preview,
  refusal,
  resend,
  revoke,
  seatsOf,
  seedAcme,
  seedWorkspace,
  setup,
  useMail,
  type Role,
  type T,
} from "./invites.fixtures";

/* Who may be invited, who gets a seat from an invite, and what the link and
   the offer in access:me show to whom. */

useMail();

/** Signed in with a token that carries an email claim (the JWT template). */
const withClaim = (t: T, subject: string, email: string) => {
  const issuer = "https://test.fes.ai";
  return t.withIdentity({ subject, issuer, tokenIdentifier: `${issuer}|${subject}`, email });
};

describe("who can be invited", () => {
  test.each([
    "",
    "dee",
    "dee@acme",
    "dee@@acme.test",
    "dee smith@acme.test",
    `${"d".repeat(250)}@acme.test`,
    // A mail service reads these as dee@acme.test, so each would be one more
    // address to count the same inbox under.
    "Dee<dee@acme.test>",
    "<dee@acme.test>",
    "x,dee@acme.test",
    '"dee@acme.test',
    "dee@acme.test;",
  ])("%j is not an address", async (address) => {
    const t = setup();
    await seedAcme(t);
    expect(await code(invite(t, "bob", address))).toBe("INVALID_INPUT");
  });

  test.each(["dee.o'brien+hvac@mail.acme-hvac.test", "DEE_1@acme.co"])("%s is", async (address) => {
    const t = setup();
    await seedAcme(t);
    expect(await code(invite(t, "bob", address))).toBeUndefined();
  });

  test("an address a member only typed in doesn't stop its owner being invited", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "cat", "dee@acme.test", undefined, false);
    expect(await code(invite(t, "bob"))).toBeUndefined();
  });

  test("an open invite is found behind one that ended with its sender", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedAcme(t);
    const open = await oldInvite(t, workspaceId, "dee@acme.test");
    await oldInvite(t, workspaceId, "dee@acme.test", { invitedBy: "bob", expiresIn: 15 * DAY_MS });
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    expect(await refusal(invite(t, "ann"))).toMatchObject({ code: "ALREADY_INVITED", inviteId: open.inviteId });
  });

  test("an approval renews the open invite, not an older expired one", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await oldInvite(t, workspaceId, "dee@acme.test", { expiresIn: -1 });
    const open = await oldInvite(t, workspaceId, "dee@acme.test");
    await approve(t, "dee@acme.test", workspaceId, "admin");
    expect((await listed(t)).filter((row) => row.status === "valid")).toMatchObject([
      { inviteId: open.inviteId, role: "admin" },
    ]);
  });

  test("200 open invites hold against parallel invites, approvals and renewals; expired ones don't count", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const expired = [];
    for (let n = 0; n < MAX_OPEN_INVITES; n++) {
      expired.push(await oldInvite(t, workspaceId, `late${n}@acme.test`, { expiresIn: -1 }));
    }
    for (let n = 0; n < MAX_OPEN_INVITES - 2; n++) await oldInvite(t, workspaceId, `open${n}@acme.test`);
    const results = await Promise.all([
      ...Array.from({ length: 5 }, (_, n) => code(invite(t, "bob", `more${n}@acme.test`))),
      code(approve(t, "asked@acme.test", workspaceId)),
      code(resend(t, "bob", expired[0]!.inviteId)),
      code(invite(t, "ann", "late1@acme.test")),
    ]);
    expect(results.filter((why) => why === undefined)).toHaveLength(2);
    expect(results.filter((why) => why === "TOO_MANY_INVITES")).toHaveLength(6);
    expect((await listed(t)).filter((row) => row.status === "valid")).toHaveLength(MAX_OPEN_INVITES);
  });
});

describe("who gets a seat", () => {
  test("one of two accounts racing for the same invite", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId, token } = await invite(t, "bob");
    await mirror(t, "dee", "dee@acme.test");
    await mirror(t, "dee2", "dee@acme.test");
    const results = await Promise.all([
      code(accept(t, "dee", { token })),
      code(accept(t, "dee2", { inviteId })),
      code(accept(t, "dee", { inviteId })),
    ]);
    expect(results.filter((why) => why === "INVITE_USED")).toHaveLength(1);
    expect(await seatsOf(t, "dee@acme.test")).toHaveLength(1);
  });

  test("not a removed person, on any link they held or on the offer", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const first = await oldInvite(t, workspaceId, "dee@acme.test");
    const second = await oldInvite(t, workspaceId, "dee@acme.test", { role: "admin" });
    await accept(t, "dee", { token: first.token });
    const [seat] = await seatsOf(t, "dee@acme.test");
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seat!.membershipId });
    expect((await me(t, "dee")).invites).toEqual([]);
    for (const { token, inviteId } of [first, second]) {
      for (const args of [{ token }, { inviteId }]) {
        expect(await code(accept(t, "dee", args))).toMatch(/^INVITE_(USED|REVOKED)$/);
      }
    }
    expect(await seatsOf(t, "dee@acme.test")).toEqual([]);
  });

  test("not a platform admin, by either way of knowing them", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "user_david", "david@private.test");
    await mirror(t, "sam", "sam@roopairs.test");
    const forDavid = await oldInvite(t, workspaceId, "david@private.test");
    const forSam = await oldInvite(t, workspaceId, "sam@roopairs.test");
    vi.stubEnv("FES_OWNER_EMAILS", "sam@roopairs.test");
    expect(await code(accept(t, "user_david", { token: forDavid.token }))).toBe("PLATFORM_ADMIN_EMAIL");
    expect(await code(accept(t, "sam", { token: forSam.token }))).toBe("PLATFORM_ADMIN_EMAIL");
  });

  test("a member with an old invite to a higher role really gets it", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "cat", "cat@acme.test");
    const { token } = await oldInvite(t, workspaceId, "cat@acme.test", { role: "admin" });
    expect(await accept(t, "cat", { token })).toEqual({ workspaceId, role: "admin" });
    expect(await seatsOf(t, "cat@acme.test")).toMatchObject([{ role: "admin" }]);
  });
});

describe("what a link is worth", () => {
  type End = (t: T, inviteId: Id<"invites">, seats: Record<string, Id<"memberships">>) => Promise<unknown>;
  test.each<[string, End]>([
    ["cancelled", (t, inviteId) => revoke(t, "bob", inviteId)],
    ["used", async (t, inviteId) => {
      await mirror(t, "dee", "dee@acme.test");
      await accept(t, "dee", { inviteId });
    }],
    ["expired", async () => vi.advanceTimersByTime(14 * DAY_MS + 1)],
    ["resent", async (t, inviteId) => {
      vi.advanceTimersByTime(RESEND_WAIT_MS);
      await resend(t, "ann", inviteId);
    }],
    ["from someone who left", (t, _, seats) =>
      as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! })],
    ["from someone who can't invite any more", (t, _, seats) =>
      as(t, "ann").mutation(api.membership.members.setRole, { membershipId: seats.bob!, role: "member" })],
  ])("the emailed one proves nothing and hides the address once the invite is %s", async (_, end) => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    const emailed = linkIn(mail.outbox[0]);
    expect(await preview(t, emailed)).toMatchObject({ status: "valid", emailProven: true });
    await end(t, inviteId, seats);
    const after = await preview(t, emailed);
    expect(after).toMatchObject({ emailProven: false, email: "d**@acme.test" });
    expect(after?.status).not.toBe("valid");
  });

  test("cancelling and inviting again leaves the first email's link dead", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const first = await invite(t, "bob");
    await pass(t);
    const emailed = linkIn(mail.outbox[0]);
    await revoke(t, "bob", first.inviteId);
    await invite(t, "bob");
    expect(await preview(t, emailed)).toMatchObject({ status: "replaced", emailProven: false });
    expect(await code(accept(t, "dee", { token: emailed }))).toBe("INVITE_REPLACED");
  });

  test("a used one stays used: after a cancel, for a teammate, and once the person left and is invited again", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { inviteId, token } = await invite(t, "bob");
    await accept(t, "dee", { token });
    await revoke(t, "bob", inviteId);
    expect(await preview(t, token)).toMatchObject({ status: "used" });
    expect(await code(accept(t, "cat", { token }))).toBe("INVITE_USED");
    const [seat] = await seatsOf(t, "dee@acme.test");
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seat!.membershipId });
    await invite(t, "bob");
    expect(await preview(t, token)).toMatchObject({ status: "used" });
  });

  test("choosing the role an invite already has doesn't change who it stands on", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const { inviteId, token } = await invite(t, "ann");
    await as(t, "bob").mutation(api.membership.invites.setRole, { inviteId, role: "member" });
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    expect(await preview(t, token)).toMatchObject({ status: "valid" });
  });

  test("a link and `accept` agree while the token still names another address", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { token } = await invite(t, "bob");
    const stale = withClaim(t, "dee", "dee@old.test");
    expect(await stale.query(api.membership.invites.preview, { token })).toMatchObject({ viewer: "confirming" });
    expect(await code(stale.mutation(api.membership.invites.accept, { token }))).toBe("EMAIL_NOT_CONFIRMED");
  });
});

describe("the offer in access:me", () => {
  const offered = async (t: T, subject = "dee") => (await me(t, subject)).invites.map((row) => row.inviteId);

  test("puts the last sent first, and another workspace can't push one out", async () => {
    const t = setup();
    await seedAcme(t);
    await seedWorkspace(t, "Beta Cooling", [["gus", "owner"]]);
    await mirror(t, "dee", "dee@acme.test");
    const acme = await invite(t, "ann");
    await pass(t);
    for (let n = 0; n < 50; n++) await revoke(t, "gus", (await invite(t, "gus")).inviteId);
    expect(await offered(t)).toEqual([acme.inviteId]);
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    const beta = await invite(t, "gus");
    expect(await offered(t)).toEqual([beta.inviteId, acme.inviteId]);
    vi.advanceTimersByTime(1_000);
    await resend(t, "ann", acme.inviteId);
    expect(await offered(t)).toEqual([acme.inviteId, beta.inviteId]);
  });

  test("still works after a resend", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    await resend(t, "bob", inviteId);
    expect(await accept(t, "dee", { inviteId })).toEqual({ workspaceId, role: "member" });
  });

  test("shows nothing while the token and the webhook disagree", async () => {
    const t = setup();
    await seedAcme(t);
    await invite(t, "bob", "dee@acme.test");
    await invite(t, "bob", "zed@elsewhere.test");
    await mirror(t, "zed", "zed@elsewhere.test");
    for (const claim of ["dee@acme.test", "old@elsewhere.test"]) {
      expect(await withClaim(t, "zed", claim).query(api.membership.access.me, {})).toMatchObject({
        email: null,
        invites: [],
        pendingRequest: null,
      });
    }
    const agrees = await withClaim(t, "zed", " Zed@Elsewhere.test ").query(api.membership.access.me, {});
    expect(agrees).toMatchObject({ email: "zed@elsewhere.test", invites: [{ workspaceName: "Acme HVAC" }] });
    expect(JSON.stringify(agrees)).not.toContain("dee@acme.test");
  });

  test("follows an address to whoever holds it now", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await mirror(t, "dee", "dee@acme.test");
    vi.advanceTimersByTime(1_000);
    await mirror(t, "dee", "dee@new.test");
    await mirror(t, "new-dee", "dee@acme.test");
    expect(await me(t, "dee")).toMatchObject({ email: "dee@new.test", invites: [] });
    expect(await offered(t, "new-dee")).toEqual([inviteId]);
  });

  test("is empty for members and platform admins", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await seedWorkspace(t, "Beta Cooling", [["gus", "owner"]]);
    await mirror(t, "gus", "gus@acme.test");
    await mirror(t, "user_david", "david@roopairs.test");
    await oldInvite(t, workspaceId, "gus@acme.test");
    await oldInvite(t, workspaceId, "david@roopairs.test");
    for (const subject of ["gus", "user_david"]) expect(await offered(t, subject)).toEqual([]);
  });
});

describe("invites made before this", () => {
  test("a link works, proves nothing, and dies at the first resend", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { inviteId, token } = await oldInvite(t, workspaceId, "dee@acme.test");
    expect(await listed(t)).toMatchObject([{ status: "valid", delivery: { state: "not_sent" } }]);
    expect(await preview(t, token)).toMatchObject({ status: "valid", emailProven: false });
    await resend(t, "bob", inviteId);
    await pass(t);
    expect(await preview(t, token)).toMatchObject({ status: "replaced" });
    expect(await accept(t, "dee", { token: linkIn(mail.outbox[0]) })).toEqual({ workspaceId, role: "member" });
  });

  test("several to one address can each be cancelled, and the last one open still seats them", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const first = await oldInvite(t, workspaceId, "dee@acme.test");
    const second = await oldInvite(t, workspaceId, "dee@acme.test", { role: "admin" });
    expect((await me(t, "dee")).invites).toHaveLength(1);
    await revoke(t, "bob", second.inviteId);
    expect(await preview(t, second.token)).toMatchObject({ status: "replaced" });
    expect(await code(accept(t, "dee", { inviteId: second.inviteId }))).toBe("INVITE_REPLACED");
    expect(await code(invite(t, "bob"))).toBe("ALREADY_INVITED");
    expect(await accept(t, "dee", { token: first.token })).toEqual({ workspaceId, role: "member" });
  });

  test("a full list in a company of 400 stays inside Convex's read limits", async () => {
    const modules = import.meta.glob("/convex/**/*.ts");
    const t = convexTest({ schema, modules, transactionLimits: true }) as T;
    const people: Array<[string, Role]> = Array.from({ length: 400 }, (_, n) => [`p${n}`, n ? "member" : "owner"]);
    const { workspaceId } = await seedWorkspace(t, "Big HVAC", people);
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let n = 0; n < 400; n++) {
        await ctx.db.insert("clerkUsers", {
          subject: `p${n}`,
          primaryEmail: `person${n}@big.test`,
          primaryEmailVerified: true,
          eventAt: now,
          updatedAt: now,
        });
      }
      for (let n = 0; n < MAX_OPEN_INVITES + 150; n++) {
        await ctx.db.insert("invites", {
          workspaceId,
          email: n % 2 ? `person${n}@big.test` : `guest${n}@big.test`,
          role: "member",
          tokenHash: await hashInviteToken(newInviteToken()),
          invitedBy: "p0",
          createdAt: now,
          expiresAt: n < MAX_OPEN_INVITES ? now + DAY_MS + n : now - n,
        });
      }
    });
    // It reads 300, and half of those are for people who are already here.
    const rows = await listed(t, "p0");
    expect(rows).toHaveLength(150);
    expect(rows.filter((row) => row.status === "valid")).toHaveLength(MAX_OPEN_INVITES / 2);
  });
});
