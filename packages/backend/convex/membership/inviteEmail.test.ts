import { describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { ADDRESS_EMAILS_PER_DAY, RESEND_WAIT_MS, WORKSPACE_EMAILS_PER_DAY } from "./invites";
import {
  accept,
  approve,
  as,
  code,
  copyLink,
  DAY_MS,
  invite,
  linkIn,
  listed,
  mail,
  mirror,
  pass,
  preview,
  resend,
  revoke,
  seedAcme,
  seedWorkspace,
  setup,
  start,
  useMail,
  type T,
} from "./invites.fixtures";

/* The invite email: what it says, what its link is worth, and what the Team
   screen learns about it. */

useMail();

/** Sends what is waiting, then lets the two minutes pass after which an
 *  unanswered email counts as not confirmed. */
async function deliver(t: T) {
  await pass(t);
  await pass(t, 2 * 60 * 1000);
}

const deliveryOf = async (t: T, inviteId: Id<"invites">) =>
  (await listed(t)).find((row) => row.inviteId === inviteId)?.delivery;

describe("what goes out", () => {
  test("one email to the invited address, saying who invited them and where", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "bob", "bob@acme.test", "Bob Admin");
    const { inviteId } = await invite(t, "bob", " Dee@Acme.test ");
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "sending" });
    await deliver(t);

    expect(mail.outbox).toHaveLength(1);
    expect(mail.outbox[0]).toMatchObject({
      from: "FES AI <invites@fes.test>",
      to: ["dee@acme.test"],
      subject: "Bob Admin invited you to Acme HVAC on FES AI",
    });
    // A reply quotes the link, so it must not go to the inviter.
    expect(mail.outbox[0]!.reply_to).toBeUndefined();
    for (const body of [mail.outbox[0]!.html, mail.outbox[0]!.text]) {
      expect(body).toContain("Bob Admin (bob@acme.test) invited you to join Acme HVAC on FES AI.");
      expect(body).toContain("This invite is for dee@acme.test and expires in 14 days.");
    }
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "sent", at: expect.any(Number) });
  });

  test("names can't add markup or a second subject line", async () => {
    const t = setup();
    await seedWorkspace(t, 'Tom & "Jo" <script>alert(1)</script>', [["ann", "owner"]]);
    await mirror(t, "ann", "ann@acme.test", "Ann\r\nBcc: everyone@acme.test");
    await invite(t, "ann");
    await deliver(t);
    const [email] = mail.outbox;
    expect(email!.subject).not.toMatch(/[\r\n]/);
    expect(email!.html).not.toContain("<script>");
    expect(email!.html).toContain("Tom &amp; &quot;Jo&quot; &lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("an inviter with no name on file goes by their address", async () => {
    const t = setup();
    await seedAcme(t);
    await invite(t, "bob");
    await deliver(t);
    expect(mail.outbox[0]!.subject).toBe("bob@acme.test invited you to Acme HVAC on FES AI");
    for (const body of [mail.outbox[0]!.html, mail.outbox[0]!.text]) {
      expect(body).toContain("bob@acme.test invited you to join Acme HVAC on FES AI.");
    }
  });

  test.each([
    ["add a link", "Overdue https://evil.test/pay", "Overdue https evil. test/pay"],
    ["add a bare address", "Pay at www.evil.test", "Pay at www. evil. test"],
    ["turn the text around", "Acme \u202Etset.live\u202C", "Acme tset. live"],
    ["be cut mid-character", `${"A".repeat(78)}🛠️ Heating`, `${"A".repeat(78)}🛠…`],
    ["lose ordinary dots", "A.J. St. Mary's A/C, Inc.", "A.J. St. Mary's A/C, Inc."],
  ])("a name can't %s", async (_, name, shown) => {
    const t = setup();
    await seedWorkspace(t, name, [["ann", "owner"]]);
    await mirror(t, "ann", "ann@acme.test", name);
    await invite(t, "ann");
    await deliver(t);
    expect(mail.outbox[0]!.subject).toBe(`${shown} invited you to ${shown} on FES AI`);
    expect(mail.outbox[0]!.text).toContain(`${shown} (ann@acme.test) invited you to join ${shown} on FES AI.`);
    expect(mail.outbox[0]!.text).toContain(`Join ${shown}\n`);
    linkIn(mail.outbox[0]!);
  });

  test("a platform admin's approval names them and keeps their address out", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "user_david", "david@roopairs.test", "Pat Platform");
    const requestId = await t.run((ctx) =>
      ctx.db.insert("accessRequests", {
        email: "dee@acme.test",
        name: "Dee",
        status: "pending",
        createdAt: Date.now(),
      }),
    );
    await as(t, "user_david").mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "existing_workspace", workspaceId, role: "member" },
    });
    await deliver(t);
    expect(mail.outbox[0]!.subject).toBe("Pat Platform invited you to Acme HVAC on FES AI");
    expect(mail.outbox[0]!.reply_to).toBeUndefined();
    expect(JSON.stringify(mail.outbox[0])).not.toContain("david@roopairs.test");
  });
});

describe("the emailed link", () => {
  test("proves the address, which the inviter's link doesn't, and only the email holds it", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { token: copied } = await invite(t, "bob");
    await deliver(t);
    const emailed = linkIn(mail.outbox[0]!);

    expect(await preview(t, copied)).toMatchObject({ status: "valid", emailProven: false });
    expect(await preview(t, emailed)).toMatchObject({
      status: "valid",
      emailProven: true,
      email: "dee@acme.test",
    });
    const stored = await t.run(async (ctx) => [
      await ctx.db.query("invites").collect(),
      await ctx.db.query("inviteLinks").collect(),
      await ctx.db.system.query("_scheduled_functions").collect(),
    ]);
    expect(stored[1]).toHaveLength(1);
    expect(JSON.stringify([stored, await listed(t)])).not.toContain(emailed);

    expect(await accept(t, "dee", { token: emailed })).toEqual({ workspaceId, role: "member" });
    expect(await preview(t, emailed)).toMatchObject({ status: "used", emailProven: false });
  });

  test.each([
    ["JSON", (text: string) => Response.json({ message: `Invalid text: ${text}` }, { status: 422 })],
    ["plain text", (text: string) => new Response(text.slice(text.indexOf("https://")), { status: 422 })],
  ])("refused with our request quoted back as %s, it isn't logged and proves nothing", async (_, refuse) => {
    const t = setup();
    await seedAcme(t);
    mail.answer = () => refuse(mail.outbox.at(-1)!.text);
    await invite(t, "bob");
    await deliver(t);
    const emailed = linkIn(mail.outbox[0]!);
    expect(console.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(emailed.slice(0, 20));
    expect(await preview(t, emailed)).toMatchObject({ status: "valid", emailProven: false });
  });

  test("a resend replaces every earlier link, starts 14 new days and changes the sender", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const { inviteId, expiresAt, token: copied } = await invite(t, "bob");
    await deliver(t);
    vi.advanceTimersByTime(3 * DAY_MS);
    await resend(t, "ann", inviteId);
    await deliver(t);

    const [first, second] = mail.outbox.map(linkIn);
    for (const token of [copied, first!]) {
      expect(await preview(t, token)).toMatchObject({ status: "replaced", emailProven: false });
      expect(await code(accept(t, "dee", { token }))).toBe("INVITE_REPLACED");
    }
    expect(await listed(t)).toMatchObject([{ inviteId, status: "valid", delivery: { state: "sent" } }]);
    expect((await listed(t))[0]!.expiresAt).toBeGreaterThan(expiresAt + 3 * DAY_MS - 1);

    // It stands on ann now, so bob leaving doesn't end it.
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    expect(await accept(t, "dee", { token: second! })).toEqual({ workspaceId, role: "member" });
  });
});

describe("when nothing goes out", () => {
  test.each([
    ["the switch is unset", { FES_INVITE_EMAIL: undefined }],
    ["the switch is only nearly on", { FES_INVITE_EMAIL: "true" }],
    ["there is no key", { RESEND_API_KEY: "" }],
    ["there is no sender", { RESEND_FROM_EMAIL: "  " }],
  ])("%s: the invite is made and the row says it wasn't emailed", async (_, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const t = setup();
    await seedAcme(t);
    const { inviteId, token } = await invite(t, "bob");
    await resend(t, "bob", inviteId);
    await deliver(t);
    expect(mail.outbox).toEqual([]);
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "not_sent" });
    expect(await preview(t, token)).toMatchObject({ status: "replaced" });
    expect((await t.query(api.features.get, {})).inviteEmail).toBe(false);
  });

  test("the app can tell that email is set up", async () => {
    expect((await setup().query(api.features.get, {})).inviteEmail).toBe(true);
  });

  test.each([
    ["Resend refuses it", "refused", () => Response.json({ message: "Domain not verified" }, { status: 403 })],
    ["Resend has an error of its own", "unconfirmed", () => new Response("Bad gateway", { status: 502 })],
    ["the connection breaks", "unconfirmed", () => { throw new TypeError("network down"); }],
  ])("%s: the row says %s, and sending again works", async (_, reason, failure) => {
    const t = setup();
    await seedAcme(t);
    mail.answer = failure;
    const { inviteId } = await invite(t, "bob");
    await deliver(t);
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "failed", at: expect.any(Number), reason });

    mail.answer = () => Response.json({ id: "email_2" });
    await resend(t, "bob", inviteId);
    await deliver(t);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "sent" });
  });

  test("a service that never answers is let go after 15 seconds", async () => {
    const limit = new AbortController();
    const limits = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    mail.answer = (signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await start(t);
    expect(await deliveryOf(t, inviteId)).toEqual({ state: "sending" });
    expect(limits).toHaveBeenCalledWith(15_000);

    limit.abort(new DOMException("The operation timed out.", "TimeoutError"));
    await start(t);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "failed", reason: "unconfirmed" });
  });

  test("an email it accepted counts as sent, even when the rest of the answer is lost", async () => {
    const t = setup();
    await seedAcme(t);
    mail.answer = () => new Response(new ReadableStream({ start: (body) => body.error(new TypeError("cut off")) }));
    const { inviteId } = await invite(t, "bob");
    await deliver(t);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "sent" });
  });

  test("no answer in two minutes counts as not confirmed, until one arrives", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    const attempt = { inviteId, round: 0 };
    await t.mutation(internal.membership.inviteEmail.giveUp, attempt);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "failed", reason: "unconfirmed" });
    await t.mutation(internal.membership.inviteEmail.finish, { ...attempt, sent: true });
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "sent" });
    // Giving up late never overwrites an answer.
    await t.mutation(internal.membership.inviteEmail.giveUp, attempt);
    expect(await deliveryOf(t, inviteId)).toMatchObject({ state: "sent" });
  });

  test("an invite cancelled before its email leaves sends nothing", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await revoke(t, "bob", inviteId);
    await deliver(t);
    expect(mail.outbox).toEqual([]);
  });

  test("a sender who loses the role before it leaves sends nothing, and the row says why", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await as(t, "ann").mutation(api.membership.members.setRole, { membershipId: seats.bob!, role: "member" });
    await deliver(t);
    expect(mail.outbox).toEqual([]);
    expect(await listed(t)).toMatchObject([
      { inviteId, status: "revoked", delivery: { state: "failed", reason: "sender_lost_access" } },
    ]);
  });
});

describe("limits", () => {
  test("two presses in a row send one email", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await resend(t, "bob", inviteId);
    await deliver(t);
    expect(mail.outbox).toHaveLength(1);
    expect(await preview(t, linkIn(mail.outbox[0]!))).toMatchObject({ status: "valid" });
  });

  test("a minute between emails, and a refusal leaves the last link working", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    const [before] = await listed(t);
    vi.advanceTimersByTime(RESEND_WAIT_MS - 1_000);
    expect(await code(resend(t, "ann", inviteId))).toBe("RATE_LIMITED");
    expect(await preview(t, linkIn(mail.outbox[0]!))).toMatchObject({ status: "valid" });
    expect(await listed(t)).toEqual([before]);
    vi.advanceTimersByTime(2_000);
    expect(await code(resend(t, "ann", inviteId))).toBeUndefined();
  });

  test("inviting again right after a cancel waits out the minute", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await pass(t);
    await revoke(t, "bob", inviteId);
    const again = await invite(t, "bob", "Dee@acme.test", "admin");
    await pass(t, RESEND_WAIT_MS - 1_000);
    expect(mail.outbox).toHaveLength(1);
    expect(await deliveryOf(t, again.inviteId)).toEqual({ state: "sending" });
    await pass(t, 1_000);
    expect(mail.outbox).toHaveLength(2);
    expect(await preview(t, linkIn(mail.outbox[1]!))).toMatchObject({ status: "valid", role: "admin" });
    await pass(t, 2 * 60 * 1000);
    expect(await deliveryOf(t, again.inviteId)).toMatchObject({ state: "sent" });
  });

  test("five a day to one address, also when the invite is cancelled and made again", async () => {
    const t = setup();
    await seedAcme(t);
    const { inviteId } = await invite(t, "bob");
    await deliver(t);
    for (let sent = 1; sent < ADDRESS_EMAILS_PER_DAY; sent++) {
      await resend(t, "bob", inviteId);
      await deliver(t);
    }
    expect(mail.outbox).toHaveLength(ADDRESS_EMAILS_PER_DAY);
    expect(await code(resend(t, "bob", inviteId))).toBe("RATE_LIMITED");

    await revoke(t, "bob", inviteId);
    const again = await invite(t, "bob");
    await deliver(t);
    expect(mail.outbox).toHaveLength(ADDRESS_EMAILS_PER_DAY);
    expect(await deliveryOf(t, again.inviteId)).toMatchObject({ state: "failed", reason: "daily_limit" });
    expect(await preview(t, again.token)).toMatchObject({ status: "valid" });

    vi.advanceTimersByTime(DAY_MS);
    await resend(t, "bob", again.inviteId);
    await deliver(t);
    expect(mail.outbox).toHaveLength(ADDRESS_EMAILS_PER_DAY + 1);
  });

  test("a workspace's daily limit stops its emails and nobody else's", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await seedWorkspace(t, "Beta Cooling", [["gus", "owner"]]);
    const { inviteId } = await invite(t, "bob");
    await deliver(t);
    await t.run(async (ctx) => {
      for (let n = 1; n < WORKSPACE_EMAILS_PER_DAY; n++) {
        await ctx.db.insert("inviteLinks", {
          inviteId,
          workspaceId,
          email: `person${n}@acme.test`,
          tokenHash: `hash-${n}`,
          via: "email",
          round: 0,
        });
      }
    });
    const refused = await invite(t, "bob", "eve@acme.test");
    await invite(t, "gus", "eve@acme.test");
    await deliver(t);
    expect(await deliveryOf(t, refused.inviteId)).toMatchObject({ state: "failed", reason: "daily_limit" });
    expect(mail.outbox.map((email) => [email.to[0], /Beta Cooling/.test(email.subject)])).toEqual([
      ["dee@acme.test", false],
      ["eve@acme.test", true],
    ]);
  });
});
