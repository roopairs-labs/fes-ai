import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  accept,
  approve,
  as,
  code,
  DAY_MS,
  invite,
  listed,
  me,
  mirror,
  oldInvite,
  preview,
  refusal,
  seedAcme,
  seedWorkspace,
  setup,
  tokenOf,
  type Role,
  type T,
} from "./invites.fixtures";

/* Managing invites from the Team screen, and what the invited person is
   offered. Email is off here; inviteEmail.test.ts covers it. */

const call = (t: T, caller: string) => ({
  resend: (inviteId: Id<"invites">) =>
    as(t, caller).mutation(api.membership.invites.resend, { inviteId }),
  revoke: (inviteId: Id<"invites">) =>
    as(t, caller).mutation(api.membership.invites.revoke, { inviteId }),
  setRole: (inviteId: Id<"invites">, role: Role) =>
    as(t, caller).mutation(api.membership.invites.setRole, { inviteId, role }),
  copyLink: async (inviteId: Id<"invites">) =>
    tokenOf((await as(t, caller).mutation(api.membership.invites.copyLink, { inviteId })).inviteUrl),
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("who can be invited", () => {
  test("nobody who already has a seat here, by the address they use now", async () => {
    const t = setup();
    await seedAcme(t);
    expect(await code(invite(t, "bob", " CAT@acme.test"))).toBe("ALREADY_A_MEMBER");
    // cat's seat was created with cat@acme.test; she uses another address now.
    await mirror(t, "cat", "cat@new.test");
    expect(await code(invite(t, "bob", "Cat@New.test "))).toBe("ALREADY_A_MEMBER");
    expect(await listed(t)).toEqual([]);
    // The one she left is free for the next person who gets it.
    expect(await code(invite(t, "bob", "cat@acme.test"))).toBeUndefined();
  });

  test("someone already here is refused in the same words wherever an invite can be made", async () => {
    // ann is one of our own staff, and nobody can invite those anywhere else.
    vi.stubEnv("FES_OWNER_EMAILS", "ann@acme.test");
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const { inviteId } = await oldInvite(t, workspaceId, "cat@acme.test");
    const refused = (email: string) => ({
      code: "ALREADY_A_MEMBER",
      message: `${email} is already a member of this workspace.`,
    });
    expect(await refusal(invite(t, "bob", " CAT@acme.test"))).toEqual(refused("cat@acme.test"));
    expect(await refusal(call(t, "bob").resend(inviteId))).toEqual(refused("cat@acme.test"));
    expect(await refusal(approve(t, "cat@acme.test", workspaceId))).toEqual(refused("cat@acme.test"));
    expect(await refusal(invite(t, "bob", "ann@acme.test"))).toEqual(refused("ann@acme.test"));
  });

  test("someone who left, or has a seat elsewhere, can be", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    await seedWorkspace(t, "Beta Cooling", [["gus", "owner"]]);
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.cat! });
    expect(await code(invite(t, "bob", "cat@acme.test"))).toBeUndefined();
    expect(await code(invite(t, "bob", "gus@acme.test"))).toBeUndefined();
  });

  test("an open invite is resent instead of doubled, by whoever may manage it", async () => {
    const t = setup();
    await seedAcme(t);
    const first = await invite(t, "bob", "dee@acme.test");
    expect(await refusal(invite(t, "ann", " DEE@acme.test"))).toMatchObject({
      code: "ALREADY_INVITED",
      inviteId: first.inviteId,
    });
    const owners = await invite(t, "ann", "eve@acme.test", "owner");
    expect((await refusal(invite(t, "ann", "eve@acme.test")))?.inviteId).toBe(owners.inviteId);
    const toAdmin = await refusal(invite(t, "bob", "eve@acme.test"));
    expect(toAdmin?.code).toBe("ALREADY_INVITED");
    expect(toAdmin).not.toHaveProperty("inviteId");
    expect(await listed(t)).toHaveLength(2);
  });

  test("inviting someone again after their invite expired renews it, with the new role", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const first = await invite(t, "bob", "dee@acme.test", "member");
    later(15 * DAY_MS);
    expect(await listed(t)).toMatchObject([{ status: "expired" }]);
    const second = await invite(t, "ann", "dee@acme.test", "admin");
    expect(second.inviteId).toBe(first.inviteId);
    expect(await listed(t)).toMatchObject([{ inviteId: first.inviteId, status: "valid", role: "admin" }]);
    expect(await code(accept(t, "dee", { token: first.token }))).toBe("INVITE_REPLACED");
    expect(await accept(t, "dee", { token: second.token })).toEqual({ workspaceId, role: "admin" });
  });
});

describe("the list", () => {
  test("shows open invites first, then expired ones, and nobody who already joined", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const expired = await invite(t, "bob", "late@acme.test");
    later(15 * DAY_MS);
    const sentAt = Date.now();
    const open = await invite(t, "bob", "dee@acme.test", "admin");
    later(1_000);
    await oldInvite(t, workspaceId, "cat@acme.test");
    const cancelled = await invite(t, "bob", "gone@acme.test");
    await call(t, "bob").revoke(cancelled.inviteId);

    const rows = await listed(t, "bob");
    expect(rows.map((row) => row.inviteId)).toEqual([open.inviteId, expired.inviteId]);
    expect(rows[0]).toEqual({
      inviteId: open.inviteId,
      email: "dee@acme.test",
      role: "admin",
      status: "valid",
      createdAt: sentAt,
      sentAt,
      expiresAt: sentAt + 14 * DAY_MS,
      delivery: { state: "not_sent" },
    });
    expect(rows[1]).toMatchObject({ status: "expired" });
  });

  test("an old invite to someone who's here shows again once their address is free", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedAcme(t);
    const open = await oldInvite(t, workspaceId, "cat@acme.test");
    const expired = await oldInvite(t, workspaceId, "cat@acme.test", { expiresIn: -1 });
    const shown = async () => (await listed(t)).map((row) => row.inviteId);
    expect(await shown()).toEqual([]);

    await mirror(t, "cat", "cat@new.test");
    expect(await shown()).toEqual([open.inviteId, expired.inviteId]);
    await mirror(t, "cat", "cat@acme.test");
    expect(await shown()).toEqual([]);

    // Leaving cancels the open one, so an old link can't bring them back.
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.cat! });
    expect(await shown()).toEqual([expired.inviteId]);
  });

  test("an invite to a member stays only while it would raise their role", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedAcme(t);
    const higher = await oldInvite(t, workspaceId, "cat@acme.test", { role: "admin" });
    await oldInvite(t, workspaceId, "cat@acme.test", { role: "admin", expiresIn: -1 });
    await oldInvite(t, workspaceId, "cat@acme.test", { role: "admin", invitedBy: "someone who left" });
    await oldInvite(t, workspaceId, "bob@acme.test", { role: "admin" });
    const shown = async () => (await listed(t)).map((row) => row.inviteId);
    expect(await shown()).toEqual([higher.inviteId]);
    await as(t, "ann").mutation(api.membership.members.setRole, { membershipId: seats.cat!, role: "admin" });
    expect(await shown()).toEqual([]);
  });

  test("an old invite to someone who joined can't be sent again, only cancelled", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const { inviteId, token } = await oldInvite(t, workspaceId, "cat@acme.test");
    expect(await code(call(t, "bob").resend(inviteId))).toBe("ALREADY_A_MEMBER");
    expect(await code(invite(t, "bob", "cat@acme.test"))).toBe("ALREADY_A_MEMBER");
    await call(t, "bob").revoke(inviteId);
    expect(await preview(t, token)).toMatchObject({ status: "revoked" });
  });
});

describe("changing an invite", () => {
  test("a new role is what they join with, and whoever changed it is the sender", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { inviteId, token } = await invite(t, "bob", "dee@acme.test", "member");
    await call(t, "ann").setRole(inviteId, "admin");
    expect(await preview(t, token)).toMatchObject({ role: "admin", status: "valid" });
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    expect(await accept(t, "dee", { token })).toEqual({ workspaceId, role: "admin" });
  });

  test("copies keep working side by side until a resend", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { inviteId, token: first } = await invite(t, "bob");
    const second = await call(t, "bob").copyLink(inviteId);
    const third = await call(t, "ann").copyLink(inviteId);
    expect(new Set([first, second, third]).size).toBe(3);
    for (const token of [first, second, third]) {
      expect(await preview(t, token)).toMatchObject({ status: "valid", emailProven: false });
    }
    await call(t, "bob").resend(inviteId);
    for (const token of [first, second, third]) {
      expect(await preview(t, token)).toMatchObject({ status: "replaced", email: "d**@acme.test" });
    }
    const fresh = await call(t, "bob").copyLink(inviteId);
    expect(await accept(t, "dee", { token: fresh })).toEqual({ workspaceId, role: "member" });
  });

  test("an invite keeps its latest 50 copies", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    const copies: string[] = [];
    for (let n = 0; n < 51; n++) copies.push(await call(t, "bob").copyLink(inviteId));
    expect(await preview(t, copies[0]!)).toBeNull();
    expect(await preview(t, copies[1]!)).toMatchObject({ status: "valid" });
    expect(await preview(t, copies[50]!)).toMatchObject({ status: "valid" });
  });

  test("an expired one has to be resent first", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId, token } = await invite(t, "bob");
    later(15 * DAY_MS);
    expect(await code(call(t, "bob").copyLink(inviteId))).toBe("INVITE_EXPIRED");
    expect(await code(call(t, "bob").setRole(inviteId, "admin"))).toBe("INVITE_EXPIRED");
    await call(t, "bob").resend(inviteId);
    expect(await listed(t)).toMatchObject([{ inviteId, status: "valid", expiresAt: Date.now() + 14 * DAY_MS }]);
    // The old link points at the newer one instead of coming back to life.
    expect(await preview(t, token)).toMatchObject({ status: "replaced" });
  });

  test("so does one whose sender lost the role, and the resender takes it over", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    expect(await listed(t)).toMatchObject([{ inviteId, status: "revoked" }]);
    expect(await code(call(t, "ann").copyLink(inviteId))).toBe("INVITE_REVOKED");
    expect(await code(call(t, "ann").setRole(inviteId, "admin"))).toBe("INVITE_REVOKED");
    await call(t, "ann").resend(inviteId);
    expect(await listed(t)).toMatchObject([{ inviteId, status: "valid" }]);
  });

  test("a used or cancelled one stays that way", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const used = await invite(t, "bob");
    await accept(t, "dee", { token: used.token });
    const cancelled = await invite(t, "bob", "eve@acme.test");
    await call(t, "bob").revoke(cancelled.inviteId);
    for (const [inviteId, why] of [
      [used.inviteId, "INVITE_USED"],
      [cancelled.inviteId, "INVITE_REVOKED"],
    ] as const) {
      const bob = call(t, "bob");
      expect(await code(bob.resend(inviteId))).toBe(why);
      expect(await code(bob.copyLink(inviteId))).toBe(why);
      expect(await code(bob.setRole(inviteId, "admin"))).toBe(why);
    }
  });

  test("only by an admin of that workspace, and an owner's invite only by an owner", async () => {
    const t = setup();
    await seedAcme(t);
    await seedWorkspace(t, "Beta Cooling", [["gus", "owner"]]);
    const plain = await invite(t, "bob", "dee@acme.test", "member");
    const owners = await invite(t, "ann", "eve@acme.test", "owner");
    for (const [caller, inviteId, why] of [
      ["cat", plain.inviteId, "FORBIDDEN"],
      ["gus", plain.inviteId, "NOT_FOUND"],
      ["zed", plain.inviteId, "NOT_A_MEMBER"],
      ["bob", owners.inviteId, "FORBIDDEN"],
    ] as const) {
      const by = call(t, caller);
      expect(await code(by.resend(inviteId))).toBe(why);
      expect(await code(by.copyLink(inviteId))).toBe(why);
      expect(await code(by.setRole(inviteId, "member"))).toBe(why);
      expect(await code(by.revoke(inviteId))).toBe(why);
    }
    expect(await code(call(t, "bob").setRole(plain.inviteId, "owner"))).toBe("FORBIDDEN");
    expect(
      (await listed(t)).map((row) => [row.email, row.role, row.status]).sort(),
    ).toEqual([
      ["dee@acme.test", "member", "valid"],
      ["eve@acme.test", "owner", "valid"],
    ]);
  });
});

describe("the invited person", () => {
  test("is offered the invite after signing in without the link, and takes it", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "ann", "ann@acme.test", "Ann Owner");
    const { inviteId, expiresAt } = await invite(t, "ann", "Dee@acme.test", "admin");
    expect(await me(t, "dee")).toMatchObject({ email: null, invites: [] });
    await mirror(t, "dee", "dee@acme.test", undefined, false);
    expect(await me(t, "dee")).toMatchObject({ email: null, invites: [] });

    await mirror(t, "dee", "dee@acme.test");
    expect(await me(t, "dee")).toMatchObject({
      member: null,
      email: "dee@acme.test",
      invites: [{ inviteId, workspaceName: "Acme HVAC", inviterName: "Ann Owner", role: "admin", expiresAt }],
    });
    expect(await accept(t, "dee", { inviteId })).toEqual({ workspaceId, role: "admin" });
    expect(await me(t, "dee")).toMatchObject({ member: { workspaceId, role: "admin" }, invites: [] });
  });

  test("is offered one invite per workspace, and none that no longer works", async () => {
    const t = setup();
    const acme = await seedAcme(t);
    await seedWorkspace(t, "Beta Cooling", [["gus", "owner"]]);
    const gone = await seedWorkspace(t, "Gone Heating", [["ida", "owner"], ["joe", "admin"]]);
    await mirror(t, "dee", "dee@acme.test");
    await oldInvite(t, acme.workspaceId, "dee@acme.test");
    const newest = await oldInvite(t, acme.workspaceId, "dee@acme.test", { role: "admin" });
    const cancelled = await invite(t, "gus");
    await call(t, "gus").revoke(cancelled.inviteId);
    await invite(t, "joe");
    await as(t, "ida").mutation(api.membership.members.remove, { membershipId: gone.seats.joe! });
    expect((await me(t, "dee")).invites.map((row) => row.inviteId)).toEqual([newest.inviteId]);
    later(15 * DAY_MS);
    expect((await me(t, "dee")).invites).toEqual([]);
  });

  test("nobody else can take it, whichever way they come", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "zed", "zed@elsewhere.test");
    const { inviteId, token } = await invite(t, "bob");
    for (const args of [{ inviteId }, { token }]) {
      expect(await code(accept(t, "zed", args))).toBe("INVITE_EMAIL_MISMATCH");
      expect(await code(accept(t, "dee", args))).toBe("EMAIL_NOT_CONFIRMED");
      expect(await code(t.mutation(api.membership.invites.accept, args))).toBe("NOT_SIGNED_IN");
    }
    expect(await code(accept(t, "zed", {}))).toBe("INVITE_INVALID");
    expect((await me(t, "zed")).invites).toEqual([]);
  });

  test("the link says how the person looking relates to it", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "bob", "bob@acme.test", "Bob Admin");
    const { token } = await invite(t, "bob");
    const seenBy = async (subject: string) =>
      (await as(t, subject).query(api.membership.invites.preview, { token }))?.viewer;
    expect(await preview(t, token)).toMatchObject({ inviterName: "Bob Admin", viewer: "signed_out" });
    expect(await seenBy("dee")).toBe("confirming");
    await mirror(t, "dee", "dee@acme.test");
    expect(await seenBy("dee")).toBe("invited");
    expect(await seenBy("bob")).toBe("other");
  });

  test("joining answers with the role they hold, not the lower one on an old invite", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "bob", "bob@acme.test");
    const { token } = await oldInvite(t, workspaceId, "bob@acme.test");
    for (let press = 0; press < 2; press++) {
      expect(await accept(t, "bob", { token })).toEqual({ workspaceId, role: "admin" });
    }
  });
});
