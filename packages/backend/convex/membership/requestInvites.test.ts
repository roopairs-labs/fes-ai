/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";

import {
  accept,
  code,
  DAY_MS,
  invite,
  linkIn,
  mail,
  me,
  mirror,
  oldInvite,
  pass,
  preview,
  refusal,
  resend,
  seedAcme,
  seedWorkspace,
  setup,
  useMail,
  type T,
} from "./invites.fixtures";

/* An invite can name the access request it answers. Nothing writes one yet, so
   these tests store the rows themselves. This version has to treat them right
   all the same: once a later one writes them, production may come back here. */

const DECIDED_AT = 1_000;

useMail();

/** Our staff approved Dee into Acme HVAC, and she hasn't used her invite. */
async function approved(t: T, { account = "dee" as string | null, expiresIn = 14 * DAY_MS } = {}) {
  const { workspaceId } = await seedAcme(t);
  await mirror(t, "dee", "dee@diner.test");
  const { inviteId, token } = await oldInvite(t, workspaceId, "dee@diner.test", {
    invitedBy: "user_david",
    expiresIn,
  });
  const requestId = await t.run(async (ctx) => {
    const accessRequestId = await ctx.db.insert("accessRequests", {
      userId: account ?? undefined,
      email: "dee@diner.test",
      name: "Dee",
      status: "invited",
      decidedBy: "user_david",
      decidedAt: DECIDED_AT,
      createdAt: DECIDED_AT,
    });
    await ctx.db.patch(inviteId, { accessRequestId });
    return accessRequestId;
  });
  const request = () => t.run((ctx) => ctx.db.get(requestId));
  return { workspaceId, inviteId, token, request };
}

/** Dee changes her address, and Eve signs up with the one Dee had. */
async function eveTakesTheAddress(t: T) {
  await mirror(t, "dee", "dee@home.test");
  await mirror(t, "eve", "dee@diner.test");
}

describe("who can use it", () => {
  test("the account that asked", async () => {
    const t = setup();
    const { workspaceId, inviteId, token } = await approved(t);
    expect((await me(t, "dee")).invites).toMatchObject([{ inviteId, workspaceName: "Acme HVAC" }]);
    expect(await accept(t, "dee", { token })).toEqual({ workspaceId, role: "member" });
  });

  test("not another account that has the address by now", async () => {
    const t = setup();
    const { inviteId, token } = await approved(t);
    await eveTakesTheAddress(t);
    expect((await me(t, "eve")).invites).toEqual([]);
    for (const by of [{ token }, { inviteId }]) {
      expect(await refusal(accept(t, "eve", by))).toEqual({
        code: "INVITE_OTHER_ACCOUNT",
        message: "This invite was for another account with this email. Open FES AI to ask for access yourself.",
      });
    }
    expect((await me(t, "eve")).member).toBeNull();
  });

  test("whoever has the address, when the request was made without an account", async () => {
    const t = setup();
    const { inviteId } = await approved(t, { account: null });
    await eveTakesTheAddress(t);
    expect((await me(t, "eve")).invites).toMatchObject([{ inviteId }]);
    await accept(t, "eve", { inviteId });
    expect((await me(t, "eve")).member).toMatchObject({ workspaceName: "Acme HVAC" });
  });

  test("nobody, when the request is gone", async () => {
    const t = setup();
    const { token, request } = await approved(t);
    const { _id } = (await request())!;
    await t.run((ctx) => ctx.db.delete(_id));
    expect((await me(t, "dee")).invites).toEqual([]);
    expect(await code(accept(t, "dee", { token }))).toBe("INVITE_OTHER_ACCOUNT");
  });

  test("someone it isn't for still gets the invite another company sent them", async () => {
    const t = setup();
    await approved(t);
    const { workspaceId } = await seedWorkspace(t, "Best Bikes", [["bea", "owner"]]);
    // It ends sooner, so it's listed after the one that isn't for Eve.
    const theirs = await oldInvite(t, workspaceId, "dee@diner.test", { invitedBy: "bea", expiresIn: DAY_MS });
    await eveTakesTheAddress(t);
    expect((await me(t, "eve")).invites).toMatchObject([{ inviteId: theirs.inviteId }]);
  });
});

describe("once a teammate sends it, it is for whoever has the address", () => {
  test("sent again", async () => {
    const t = setup();
    const { inviteId, token } = await approved(t);
    await eveTakesTheAddress(t);
    await resend(t, "ann", inviteId);
    await pass(t);
    expect(await preview(t, token)).toMatchObject({ status: "replaced" });
    expect((await me(t, "eve")).invites).toMatchObject([{ inviteId }]);
    await accept(t, "eve", { token: linkIn(mail.outbox[0]) });
    expect((await me(t, "eve")).member).toMatchObject({ workspaceName: "Acme HVAC", role: "member" });
  });

  test("or the address invited again after it ran out", async () => {
    const t = setup();
    const { inviteId } = await approved(t, { expiresIn: -1 });
    await eveTakesTheAddress(t);
    const again = await invite(t, "ann", "dee@diner.test");
    expect(again.inviteId).toBe(inviteId);
    await accept(t, "eve", { token: again.token });
    expect((await me(t, "eve")).member).toMatchObject({ workspaceName: "Acme HVAC" });
  });
});

describe("the request closes when they join", () => {
  test.each([
    ["with the account that asked", "dee"],
    ["with the address, when no account asked", null],
  ])("%s, and keeps the day our staff decided", async (_, account) => {
    const t = setup();
    const { inviteId, request } = await approved(t, { account });
    await accept(t, "dee", { inviteId });
    expect(await request()).toMatchObject({ status: "approved", decidedAt: DECIDED_AT, decidedBy: "user_david" });
  });

  test("another company, by its own invite", async () => {
    const t = setup();
    const { request } = await approved(t);
    const { workspaceId } = await seedWorkspace(t, "Best Bikes", [["bea", "owner"]]);
    const { inviteId } = await oldInvite(t, workspaceId, "dee@diner.test", { invitedBy: "bea" });
    await accept(t, "dee", { inviteId });
    expect(await request()).toMatchObject({ status: "approved", decidedAt: DECIDED_AT });
  });
});
