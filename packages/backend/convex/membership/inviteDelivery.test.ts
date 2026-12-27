import { describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { workspaceInviteHtml, workspaceInviteSubject, workspaceInviteText } from "../emails/workspaceInvite";
import { ADDRESS_EMAILS_PER_DAY, RESEND_WAIT_MS, WORKSPACE_EMAILS_PER_DAY } from "./invites";
import {
  accept,
  approve,
  as,
  code,
  copyLink,
  DAY_MS,
  holdAnswer,
  invite,
  linkIn,
  listed,
  mail,
  me,
  mirror,
  oldInvite,
  pass,
  preview,
  resend,
  revoke,
  seatsOf,
  seedAcme,
  seedWorkspace,
  setup,
  start,
  useMail,
  type T,
} from "./invites.fixtures";

/* The timing and counting around invite emails: presses that cross, answers
   that come late, and what does and doesn't count toward a limit. */

useMail();

const deliveryOf = async (t: T, inviteId: Id<"invites">) =>
  (await listed(t)).find((row) => row.inviteId === inviteId)?.delivery;

/** Links straight into the table, as many as a test needs. */
async function addLinks(t: T, inviteId: Id<"invites">, via: "email" | "copy", count: number, email = "dee@acme.test") {
  await t.run(async (ctx) => {
    const { workspaceId } = (await ctx.db.get(inviteId))!;
    for (let n = 0; n < count; n++) {
      await ctx.db.insert("inviteLinks", { inviteId, workspaceId, email, tokenHash: `${via}-${n}`, via, round: 0 });
    }
  });
}

describe("while an email is on its way", () => {
  test("two admins inviting one address at once make one invite and one email", async () => {
    const t = setup();
    await seedAcme(t);
    const results = await Promise.all(
      ["ann", "bob", "ann", "bob"].map((sender) =>
        code(invite(t, sender, sender === "ann" ? "dee@acme.test" : " DEE@Acme.Test ")),
      ),
    );
    expect(results.filter((why) => why === undefined)).toHaveLength(1);
    expect(results.filter((why) => why === "ALREADY_INVITED")).toHaveLength(3);
    await pass(t);
    expect(mail.outbox).toHaveLength(1);
    expect(await listed(t)).toHaveLength(1);
  });

  test("two admins pressing Resend at once send one email", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    await Promise.all(["ann", "bob", "ann"].map((sender) => resend(t, sender, inviteId)));
    await pass(t);
    expect(mail.outbox).toHaveLength(2);
    expect(await preview(t, linkIn(mail.outbox[1]))).toMatchObject({ status: "valid", emailProven: true });
    expect(await preview(t, linkIn(mail.outbox[0]))).toMatchObject({ status: "replaced" });
  });

  test("cancelling kills the link about to arrive, and the late answer revives nothing", async () => {
    const t = setup();
    await seedAcme(t);
    const release = holdAnswer();
    const { inviteId } = await invite(t, "bob");
    await start(t);
    await revoke(t, "bob", inviteId);
    release();
    await pass(t, 2 * 60 * 1000);
    expect(await listed(t)).toEqual([]);
    expect(await preview(t, linkIn(mail.outbox[0]))).toMatchObject({ status: "revoked", emailProven: false });
  });

  test("after a resend, an answer about the first email no longer counts", async () => {
    const t = setup();
    await seedAcme(t);
    const release = holdAnswer();
    const { inviteId } = await invite(t, "bob");
    await start(t);
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    mail.answer = () => Response.json({ message: "no" }, { status: 422 });
    await resend(t, "ann", inviteId);
    await start(t);
    release();
    await pass(t);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "failed", reason: "refused" });
  });

  test("someone who accepts before the answer arrives keeps one seat, and nothing else goes out", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const release = holdAnswer();
    const { inviteId } = await invite(t, "bob");
    await start(t);
    await accept(t, "dee", { token: linkIn(mail.outbox[0]) });
    release();
    await pass(t, 2 * 60 * 1000);
    expect(await seatsOf(t, "dee@acme.test")).toHaveLength(1);
    expect(await code(resend(t, "bob", inviteId))).toBe("INVITE_USED");
    expect(mail.outbox).toHaveLength(1);
  });
});

describe("what the row says about its email", () => {
  test("sending for two minutes, then not confirmed", async () => {
    const t = setup();
    await seedAcme(t);
    holdAnswer();
    const { inviteId } = await invite(t, "bob");
    await start(t, 110 * 1000);
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "sending" });
    await start(t, 10 * 1000);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "failed", reason: "unconfirmed" });
  });

  test("the first email's two minutes don't run out on the second", async () => {
    const t = setup();
    await seedAcme(t);
    holdAnswer();
    const { inviteId } = await invite(t, "bob");
    await start(t);
    vi.advanceTimersByTime(90 * 1000);
    await resend(t, "bob", inviteId);
    await start(t, 60 * 1000);
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "sending" });
  });

  test("one that waited out the minute still gets its two minutes", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId: cancelled } = await invite(t, "bob");
    await pass(t);
    await revoke(t, "bob", cancelled);
    holdAnswer();
    const { inviteId } = await invite(t, "bob");
    await start(t, RESEND_WAIT_MS);
    expect(mail.outbox).toHaveLength(2);
    await start(t, 90_000);
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "sending" });
    await start(t, 30_000);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "failed", reason: "unconfirmed" });
  });

  test("a renewed invite no longer says sent when nothing went out this time", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "sent" });
    vi.stubEnv("FES_INVITE_EMAIL", undefined);
    await resend(t, "bob", inviteId);
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "not_sent" });
  });
});

describe("counting emails", () => {
  test("the minute and the five a day go by the latest emails", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    vi.advanceTimersByTime(2 * DAY_MS);
    for (let sent = 0; sent < ADDRESS_EMAILS_PER_DAY; sent++) {
      await resend(t, "bob", inviteId);
      await pass(t);
      expect(await code(resend(t, "bob", inviteId))).toBe("RATE_LIMITED");
      vi.advanceTimersByTime(RESEND_WAIT_MS + 1_000);
    }
    expect(await code(resend(t, "bob", inviteId))).toBe("RATE_LIMITED");
    vi.advanceTimersByTime(23 * 60 * 60 * 1000);
    expect(await code(resend(t, "bob", inviteId))).toBe("RATE_LIMITED");
  });

  test("copied links and another workspace's emails count toward neither limit", async () => {
    const t = setup();
    await seedAcme(t);
    const beta = await seedWorkspace(t, "Beta Cooling", [["gus", "owner"]]);
    const theirs = await oldInvite(t, beta.workspaceId, "dee@acme.test", { invitedBy: "gus" });
    await addLinks(t, theirs.inviteId, "email", WORKSPACE_EMAILS_PER_DAY);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    await addLinks(t, inviteId, "copy", WORKSPACE_EMAILS_PER_DAY);
    await resend(t, "bob", inviteId);
    await pass(t);
    expect(mail.outbox).toHaveLength(2);
  });

  test("100 a day from one workspace, however many invites are made at once", async () => {
    const t = setup();
    await seedAcme(t);
    const people = Array.from({ length: WORKSPACE_EMAILS_PER_DAY + 20 }, (_, n) => `person${n}@acme.test`);
    await Promise.all(people.map((email) => invite(t, "bob", email)));
    await pass(t);
    expect(mail.outbox).toHaveLength(WORKSPACE_EMAILS_PER_DAY);
    const reasons = (await listed(t)).map(({ delivery }) => (delivery.state === "failed" ? delivery.reason : delivery.state));
    expect(reasons.filter((reason) => reason === "daily_limit")).toHaveLength(20);
    expect(reasons.filter((reason) => reason === "sent")).toHaveLength(WORKSPACE_EMAILS_PER_DAY);
  });

  test("approving requests can't mail an address past its limits", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    for (let n = 0; n < ADDRESS_EMAILS_PER_DAY + 3; n++) {
      await approve(t, "dee@acme.test", workspaceId);
      await pass(t);
      vi.advanceTimersByTime(RESEND_WAIT_MS);
    }
    expect(mail.outbox).toHaveLength(ADDRESS_EMAILS_PER_DAY);
  });

  test("with none left today, an expired invite is renewed all the same, with a link to copy", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const again = [
      (email: string, inviteId: Id<"invites">) => resend(t, "bob", inviteId),
      (email: string) => invite(t, "ann", email),
      (email: string) => approve(t, email, workspaceId),
    ];
    const invites = [];
    for (const [n, renew] of again.entries()) {
      const email = `late${n}@acme.test`;
      invites.push({ email, renew, ...(await invite(t, "bob", email)) });
    }
    vi.advanceTimersByTime(15 * DAY_MS);
    const { inviteId: open } = await invite(t, "bob");
    await pass(t);
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    await addLinks(t, open, "email", WORKSPACE_EMAILS_PER_DAY, "someone@acme.test");
    mail.outbox = [];

    for (const { email, inviteId, renew } of invites) {
      await renew(email, inviteId);
      await pass(t);
      expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "failed", reason: "daily_limit" });
      expect(await preview(t, await copyLink(t, "bob", inviteId))).toMatchObject({ status: "valid", email });
    }
    // One that still works keeps the link they already have.
    expect(await code(resend(t, "bob", open))).toBe("RATE_LIMITED");
    expect(await code(copyLink(t, "bob", open))).toBeUndefined();
    expect(mail.outbox).toEqual([]);
  });

  test("with email switched off again, nothing limits a resend", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    vi.stubEnv("FES_INVITE_EMAIL", undefined);
    expect(await code(resend(t, "bob", inviteId))).toBeUndefined();
  });
});

describe("whose name and address go into the email", () => {
  test("a platform admin's address stays out, also when they have their own seat", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "user_david", "david@roopairs.test", "Pat Platform");
    await t.mutation(internal.membership.members.bootstrapOwner, {
      userId: "user_david",
      email: "david@roopairs.test",
    });
    await approve(t, "dee@acme.test", workspaceId);
    await pass(t);
    expect(mail.outbox).toHaveLength(1);
    expect(JSON.stringify(mail.outbox)).not.toContain("david@roopairs.test");
  });

  test("the seat's name when Clerk has none, as on the invite page, with the address they use now", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    await t.run((ctx) => ctx.db.patch(seats.bob!, { name: "Bob Seat" }));
    await mirror(t, "bob", "bob@new.test");
    await mirror(t, "dee", "dee@acme.test");
    const { token } = await invite(t, "bob");
    await pass(t);
    expect(mail.outbox[0]!.text).toContain("Bob Seat (bob@new.test) invited you");
    expect(await preview(t, token)).toMatchObject({ inviterName: "Bob Seat" });
    expect(await me(t, "dee")).toMatchObject({ invites: [{ inviterName: "Bob Seat" }] });
  });

  test("long names are cut, and no field can add markup", () => {
    const email = {
      workspaceName: `<b>${"W".repeat(500)}`,
      inviterName: `<i>${"I".repeat(500)}`,
      inviterEmail: "ann@acme.test",
      to: '"><img/src=x>@acme.test',
      url: "https://beta.fes.test/invite/abc",
      expiresInDays: 14,
      logoUrl: "https://beta.fes.test/fes-ai-mark.png",
    };
    const html = workspaceInviteHtml(email);
    for (const markup of ["<b>", "<i>", "<img/src=x>"]) expect(html).not.toContain(markup);
    for (const part of [workspaceInviteSubject(email), workspaceInviteText(email), html]) {
      expect(part).not.toMatch(/W{80}|I{80}/);
    }
  });
});

describe("what the inviter can get hold of", () => {
  test("never the emailed link: not from an answer, a row, a scheduled call or a log", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "bob", "bob@acme.test", "Bob Admin");
    const seen: unknown[] = [];
    const created = await as(t, "bob").mutation(api.membership.invites.create, {
      email: "dee@acme.test",
      role: "member",
    });
    seen.push(created);
    await pass(t);
    seen.push(await listed(t, "bob"));
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    seen.push(await resend(t, "bob", created.inviteId));
    await pass(t);
    seen.push(await copyLink(t, "bob", created.inviteId), await listed(t, "bob"));
    seen.push(
      await t.run(async (ctx) => [
        await ctx.db.query("invites").collect(),
        await ctx.db.query("inviteLinks").collect(),
        await ctx.db.system.query("_scheduled_functions").collect(),
      ]),
    );
    seen.push(vi.mocked(console.error).mock.calls);
    expect(mail.outbox).toHaveLength(2);
    for (const email of mail.outbox) expect(JSON.stringify(seen)).not.toContain(linkIn(email));
  });

  test("and none of theirs is ever called proven", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const old = await oldInvite(t, workspaceId, "eve@acme.test");
    const { inviteId, token } = await invite(t, "bob");
    await pass(t);
    const taken = [token, old.token, await copyLink(t, "bob", inviteId), await copyLink(t, "bob", old.inviteId)];
    vi.advanceTimersByTime(RESEND_WAIT_MS);
    await resend(t, "bob", inviteId);
    await pass(t);
    taken.push(await copyLink(t, "bob", inviteId));
    vi.advanceTimersByTime(15 * DAY_MS);
    taken.push((await invite(t, "bob")).token);
    for (const token of taken) expect(await preview(t, token)).toMatchObject({ emailProven: false });
  });
});
