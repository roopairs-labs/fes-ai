/// <reference types="vite/client" />
import { beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  accept,
  as,
  code,
  DAY_MS,
  invite,
  linkIn,
  listed,
  mail,
  me,
  mirror,
  pass,
  preview,
  resend as resendAsTeammate,
  revoke,
  seedAcme,
  seedWorkspace,
  setup,
  takeOffer,
  tokenOf,
  useMail,
  type T,
} from "./invites.fixtures";

/* Approving an access request sends the invite a teammate would send. The
   person gets their seat when they accept it, and not before. */

const { requestAccess, askAgain, listRequests, decideRequest } = api.membership.access;
const { list, resend, copyLink, cancel } = api.membership.approvals;

const DAVID = "user_david";
const ALEX = "user_alex";
const MINUTE = 60_000;

useMail();
beforeEach(() => vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", `${DAVID},${ALEX}`));

type Placement =
  | { kind: "new_workspace"; name: string }
  | { kind: "existing_workspace"; workspaceId: Id<"workspaces">; role: "admin" | "member" };

const ask = async (t: T, who = "dee") =>
  (await as(t, who).mutation(requestAccess, { name: "Dee Ortiz", company: "Dee's Diner" })).requestId;

const approve = (t: T, requestId: Id<"accessRequests">, placement?: Placement) =>
  as(t, DAVID).mutation(decideRequest, { requestId, decision: "approve", ...(placement ? { placement } : {}) });

const into = (workspaceId: Id<"workspaces">, role: "admin" | "member" = "member"): Placement => ({
  kind: "existing_workspace",
  workspaceId,
  role,
});

/** Dee asked and David approved, into a new workspace unless told otherwise. */
async function approved(t: T, placement?: (t: T) => Promise<Placement>) {
  await mirror(t, DAVID, "david@roopairs.test", "David B");
  await mirror(t, "dee", "dee@diner.test");
  const requestId = await ask(t);
  const answer = await approve(t, requestId, await placement?.(t));
  await pass(t);
  return { requestId, workspaceId: answer.workspaceId!, copied: tokenOf(answer.inviteUrl!) };
}

const approvals = (t: T, who = DAVID) => as(t, who).query(list, {});
const waiting = (t: T) => as(t, DAVID).query(listRequests, { status: "pending" });
const workspaces = (t: T) => t.run((ctx) => ctx.db.query("workspaces").collect());
const canOpen = async (t: T, who: string) =>
  (await code(as(t, who).query(api.threads.listForCurrentUser, {}))) === undefined;

describe("approving someone", () => {
  test("emails the address they use now, and lets them in once they open that link and join", async () => {
    const t = setup();
    await mirror(t, DAVID, "david@roopairs.test", "David B");
    await mirror(t, "dee", "dee@old.test");
    const requestId = await ask(t);
    await mirror(t, "dee", "dee@diner.test");
    expect(await approve(t, requestId)).toMatchObject({ status: "invited" });
    await pass(t);

    expect(mail.outbox).toHaveLength(1);
    expect(mail.outbox[0]).toMatchObject({
      to: ["dee@diner.test"],
      subject: "David B invited you to Dee's Diner on FES AI",
    });
    expect(await canOpen(t, "dee")).toBe(false);
    expect(await approvals(t)).toMatchObject([
      {
        requestId, name: "Dee Ortiz", email: "dee@diner.test", workspaceName: "Dee's Diner", role: "owner",
        status: "valid", delivery: { state: "sent" },
      },
    ]);

    const token = linkIn(mail.outbox[0]);
    expect(await preview(t, token)).toMatchObject({ workspaceName: "Dee's Diner", emailProven: true });
    await accept(t, "dee", { token });

    expect(await canOpen(t, "dee")).toBe(true);
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Dee's Diner", role: "owner" });
    expect(await preview(t, token)).toMatchObject({ status: "used" });
    expect(await approvals(t)).toEqual([]);
    expect(await as(t, DAVID).query(listRequests, { status: "approved" })).toMatchObject([{ requestId }]);
  });

  test("already signed in and waiting, they are offered it and join with one press", async () => {
    const t = setup();
    await approved(t);
    expect(await me(t, "dee")).toMatchObject({
      member: null,
      pendingRequest: { status: "invited" },
      invites: [{ workspaceName: "Dee's Diner", inviterName: "David B", role: "owner" }],
    });
    await takeOffer(t, "dee");
    expect(await me(t, "dee")).toMatchObject({ member: { workspaceName: "Dee's Diner" }, pendingRequest: null, invites: [] });
  });

  test("without email set up, it is never shown as sent, and the link does the same", async () => {
    vi.stubEnv("FES_INVITE_EMAIL", "");
    const t = setup();
    const { requestId, copied } = await approved(t);
    expect(mail.outbox).toEqual([]);
    expect(await approvals(t)).toMatchObject([{ requestId, status: "valid", delivery: { state: "not_sent" } }]);
    await accept(t, "dee", { token: copied });
    expect((await me(t, "dee")).member).toMatchObject({ role: "owner" });
  });

  test("the name on the seat is the one on their account, else the one they asked with", async () => {
    const t = setup();
    const { workspaceId } = await approved(t);
    await takeOffer(t, "dee");
    const named = async () =>
      await t.run(async (ctx) =>
        (await ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect())
          .map(({ name }) => name),
      );
    expect(await named()).toEqual(["Dee Ortiz"]);

    await mirror(t, "eve", "eve@diner.test", "Eve Lane");
    await approve(t, await ask(t, "eve"), into(workspaceId));
    await takeOffer(t, "eve");
    expect(await named()).toEqual(["Dee Ortiz", "Eve Lane"]);
  });
});

describe("while they haven't joined, our staff can", () => {
  test("send it again after a minute: 14 more days, and only the new link works", async () => {
    const t = setup();
    const { requestId, copied } = await approved(t);
    expect(await code(as(t, ALEX).mutation(resend, { requestId }))).toBe("RATE_LIMITED");
    await pass(t, 2 * DAY_MS);
    await as(t, ALEX).mutation(resend, { requestId });
    await pass(t);

    expect(mail.outbox).toHaveLength(2);
    const [row] = await approvals(t);
    expect(row).toMatchObject({ requestId, status: "valid", delivery: { state: "sent" } });
    expect(row!.expiresAt - Date.now()).toBeGreaterThan(13 * DAY_MS);
    for (const token of [copied, linkIn(mail.outbox[0])]) {
      expect(await code(accept(t, "dee", { token }))).toBe("INVITE_REPLACED");
    }
    await accept(t, "dee", { token: linkIn(mail.outbox[1]) });
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Dee's Diner" });
  });

  test("copy its link, which sends nothing and leaves the other links working", async () => {
    const t = setup();
    const { requestId, copied } = await approved(t);
    const { inviteUrl } = await as(t, ALEX).mutation(copyLink, { requestId });
    await pass(t);
    expect(mail.outbox).toHaveLength(1);
    expect(await preview(t, copied)).toMatchObject({ status: "valid" });
    // A copy can be passed to anyone, so it proves nothing about the inbox.
    expect(await preview(t, tokenOf(inviteUrl))).toMatchObject({ status: "valid", emailProven: false });
    await accept(t, "dee", { token: tokenOf(inviteUrl) });
  });

  test("find the ones sent last at the top of the list", async () => {
    const t = setup();
    const { requestId: dees } = await approved(t);
    await pass(t, DAY_MS);
    await mirror(t, "eve", "eve@diner.test");
    const eves = await ask(t, "eve");
    await approve(t, eves);
    const order = async () => (await approvals(t)).map(({ requestId }) => requestId);
    expect(await order()).toEqual([eves, dees]);
    await pass(t, DAY_MS);
    await as(t, DAVID).mutation(resend, { requestId: dees });
    expect(await order()).toEqual([dees, eves]);
  });

  test("take it back and approve again as often as they like: the latest invite counts", async () => {
    const t = setup();
    const { requestId, workspaceId } = await approved(t);
    for (let round = 0; round < 20; round += 1) {
      await as(t, DAVID).mutation(cancel, { requestId });
      await approve(t, requestId);
    }
    expect(await approvals(t)).toMatchObject([{ requestId, status: "valid" }]);
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member).toMatchObject({ workspaceId });
  });

  test("take it back, which puts the request in line again", async () => {
    const t = setup();
    const { requestId, workspaceId, copied } = await approved(t);
    await as(t, ALEX).mutation(cancel, { requestId });

    expect(await code(accept(t, "dee", { token: copied }))).toBe("INVITE_REVOKED");
    expect(await me(t, "dee")).toMatchObject({ pendingRequest: { status: "pending" }, invites: [] });
    expect(await approvals(t)).toEqual([]);
    expect(await waiting(t)).toMatchObject([{ requestId, decidedAt: null }]);
    const log = await t.run((ctx) =>
      ctx.db.query("workspaceEvents").withIndex("by_workspaceId_and_at", (q) => q.eq("workspaceId", workspaceId)).collect(),
    );
    expect(log.map(({ actorUserId, event }) => [actorUserId, event.kind])).toEqual([
      [DAVID, "invite_sent"],
      [ALEX, "invite_cancelled"],
    ]);

    for (const change of [resend, copyLink, cancel]) {
      expect(await code(as(t, DAVID).mutation(change, { requestId }))).toBe("INVITE_REVOKED");
    }
    await as(t, DAVID).mutation(decideRequest, { requestId, decision: "deny" });
    expect((await me(t, "dee")).pendingRequest).toMatchObject({ status: "denied" });
  });

  test("do none of that once they joined", async () => {
    const t = setup();
    const { requestId } = await approved(t);
    await takeOffer(t, "dee");
    for (const change of [resend, copyLink, cancel]) {
      expect(await code(as(t, DAVID).mutation(change, { requestId }))).toBe("INVITE_USED");
    }
    expect((await me(t, "dee")).member).toMatchObject({ role: "owner" });
  });

  test("and nobody else can, not even an owner there or the person themselves", async () => {
    const t = setup();
    const { requestId } = await approved(t, async () => into((await seedAcme(t)).workspaceId));
    for (const who of ["ann", "bob", "cat", "dee"]) {
      expect(await code(approvals(t, who))).toBe("FORBIDDEN");
      for (const change of [resend, copyLink, cancel]) {
        expect(await code(as(t, who).mutation(change, { requestId }))).toBe("FORBIDDEN");
      }
    }
    expect(await code(t.query(list, {}))).toBe("NOT_SIGNED_IN");
    expect(await approvals(t)).toMatchObject([{ requestId, status: "valid" }]);
  });

  test("see that it stopped when whoever approved has left us, and send it again", async () => {
    const t = setup();
    const { requestId, copied } = await approved(t);
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", ALEX);
    expect(await code(accept(t, "dee", { token: copied }))).toBe("INVITE_REVOKED");
    expect((await me(t, "dee")).pendingRequest).toMatchObject({ status: "invite_ended" });
    expect(await approvals(t, ALEX)).toMatchObject([{ requestId, status: "revoked" }]);

    await as(t, ALEX).mutation(resend, { requestId });
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Dee's Diner" });
  });
});

describe("an invite that no longer works", () => {
  test("ran out: they are told so, and can ask for another without filling anything in", async () => {
    const t = setup();
    const { requestId, workspaceId, copied } = await approved(t);
    await pass(t, 14 * DAY_MS);
    expect(await me(t, "dee")).toMatchObject({ pendingRequest: { status: "invite_ended" }, invites: [] });
    expect(await code(accept(t, "dee", { token: copied }))).toBe("INVITE_EXPIRED");
    expect(await approvals(t)).toMatchObject([{ requestId, status: "expired" }]);
    expect(await code(as(t, DAVID).mutation(copyLink, { requestId }))).toBe("INVITE_EXPIRED");

    const askedAt = Date.now();
    await as(t, "dee").mutation(askAgain, {});
    const { pendingRequest } = await me(t, "dee");
    expect(pendingRequest).toMatchObject({ status: "pending" });
    expect(pendingRequest!.createdAt).toBeGreaterThanOrEqual(askedAt);
    expect(await approvals(t)).toEqual([]);
    expect(await waiting(t)).toMatchObject([{ requestId, name: "Dee Ortiz", company: "Dee's Diner", decidedAt: null }]);

    // The company made for them the first time is still there, and still empty.
    const again = await approve(t, requestId, { kind: "new_workspace", name: "Dee's Kitchen" });
    expect(again.workspaceId).toBe(workspaceId);
    expect(await workspaces(t)).toMatchObject([{ name: "Dee's Kitchen", ownerUserId: "dee" }]);
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Dee's Kitchen", role: "owner" });
  });

  test("ran out, and our staff send it again before they ask", async () => {
    const t = setup();
    const { requestId } = await approved(t);
    await pass(t, 20 * DAY_MS);
    await as(t, DAVID).mutation(resend, { requestId });
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member).toMatchObject({ role: "owner" });
  });

  test("cancelled by an admin there: it leaves our list, and they can ask again", async () => {
    const t = setup();
    const { requestId } = await approved(t, async () => into((await seedAcme(t)).workspaceId));
    const [row] = await listed(t, "bob");
    await revoke(t, "bob", row!.inviteId);

    expect(await approvals(t)).toEqual([]);
    expect(await code(as(t, DAVID).mutation(resend, { requestId }))).toBe("INVITE_REVOKED");
    expect(await me(t, "dee")).toMatchObject({ pendingRequest: { status: "invite_ended" }, invites: [] });
    await as(t, "dee").mutation(askAgain, {});
    expect(await waiting(t)).toMatchObject([{ requestId }]);
  });

  test("sent to an address they changed since: the next one goes to the new address", async () => {
    const t = setup();
    const { requestId, copied } = await approved(t);
    await mirror(t, "dee", "dee@home.test");
    expect(await code(accept(t, "dee", { token: copied }))).toBe("INVITE_EMAIL_MISMATCH");
    expect(await me(t, "dee")).toMatchObject({ pendingRequest: { status: "invite_ended" }, invites: [] });

    await as(t, "dee").mutation(askAgain, {});
    await approve(t, requestId);
    await pass(t);
    expect(mail.outbox.map(({ to }) => to)).toEqual([["dee@diner.test"], ["dee@home.test"]]);
    expect(await workspaces(t)).toHaveLength(1);
    expect(await code(accept(t, "dee", { token: copied }))).toBe("INVITE_REVOKED");
    await takeOffer(t, "dee");
  });

  test("the request form in a tab from before asks again too", async () => {
    const t = setup();
    const { requestId } = await approved(t);
    await pass(t, 14 * DAY_MS);
    const again = await as(t, "dee").mutation(requestAccess, { name: "Dee O", note: "Still keen." });
    expect(again).toEqual({ requestId, status: "pending" });
    expect(await waiting(t)).toMatchObject([{ name: "Dee O", company: "Dee's Diner", note: "Still keen." }]);
  });

  test("asking for another changes nothing while theirs works, while they wait, or if we never sent one", async () => {
    const t = setup();
    const { requestId } = await approved(t);
    const row = () => t.run((ctx) => ctx.db.get(requestId));
    const before = await row();
    expect(await code(as(t, "dee").mutation(askAgain, {}))).toBe("ALREADY_INVITED");
    expect(await code(as(t, "dee").mutation(requestAccess, { name: "Dee" }))).toBe("ALREADY_INVITED");
    expect(await row()).toEqual(before);

    await as(t, DAVID).mutation(cancel, { requestId });
    const pending = await row();
    await pass(t, MINUTE);
    await as(t, "dee").mutation(askAgain, {});
    expect(await row()).toEqual(pending);

    await mirror(t, "eve", "eve@diner.test");
    expect(await code(as(t, "eve").mutation(askAgain, {}))).toBe("NOT_INVITED");
    await as(t, DAVID).mutation(decideRequest, { requestId: await ask(t, "eve"), decision: "deny" });
    expect(await code(as(t, "eve").mutation(askAgain, {}))).toBe("NOT_INVITED");
    expect((await me(t, "eve")).pendingRequest).toMatchObject({ status: "denied" });
    expect(await code(t.mutation(askAgain, {}))).toBe("NOT_SIGNED_IN");
  });
});

describe("who it lets in", () => {
  test("only the account that asked, even when another one has the address by then", async () => {
    const t = setup();
    const { requestId, copied } = await approved(t);
    await mirror(t, "dee", "dee@home.test");
    await mirror(t, "eve", "dee@diner.test");
    expect(await me(t, "eve")).toMatchObject({ pendingRequest: null, invites: [] });
    const [row] = await approvals(t);
    for (const by of [{ token: copied }, { token: linkIn(mail.outbox[0]) }, { inviteId: row!.inviteId }]) {
      expect(await code(accept(t, "eve", by))).toBe("INVITE_OTHER_ACCOUNT");
    }
    // Sent again, it goes to the same address and is still Dee's.
    await pass(t, DAY_MS);
    await as(t, DAVID).mutation(resend, { requestId });
    await pass(t);
    expect(await code(accept(t, "eve", { token: linkIn(mail.outbox[1]) }))).toBe("INVITE_OTHER_ACCOUNT");
    expect(await t.run((ctx) => ctx.db.query("memberships").collect())).toEqual([]);

    expect(await ask(t, "eve")).not.toBe(requestId);
  });

  test("whoever has the address, once an admin there sends it again as their own", async () => {
    const t = setup();
    const { requestId } = await approved(t, async () => into((await seedAcme(t)).workspaceId));
    await pass(t, DAY_MS);
    const [row] = await listed(t, "bob");
    await resendAsTeammate(t, "bob", row!.inviteId);
    await pass(t);
    expect(await approvals(t)).toEqual([]);
    expect(await code(as(t, DAVID).mutation(cancel, { requestId }))).toBe("NOT_FOUND");

    expect((await me(t, "dee")).invites).toMatchObject([{ inviteId: row!.inviteId, workspaceName: "Acme HVAC" }]);
    await accept(t, "dee", { token: linkIn(mail.outbox[1]) });
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Acme HVAC", role: "member" });
    expect(await as(t, DAVID).query(listRequests, { status: "approved" })).toMatchObject([{ requestId }]);
  });

  test("whoever has the address, for a request from before asking needed an account", async () => {
    const t = setup();
    const requestId = await t.run((ctx) =>
      ctx.db.insert("accessRequests", { email: "Dee@Diner.test", name: "Dee", status: "pending", createdAt: Date.now() }),
    );
    await approve(t, requestId);
    await mirror(t, "dee", "dee@diner.test");
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Dee workspace", role: "owner" });
    expect(await as(t, DAVID).query(listRequests, { status: "approved" })).toMatchObject([{ requestId }]);
    expect(await approvals(t)).toEqual([]);
  });

  test("nobody, once they joined another workspace, even after that seat ends", async () => {
    const t = setup();
    const { copied } = await approved(t);
    await seedAcme(t);
    const { inviteId } = await invite(t, "ann", "dee@diner.test");
    await accept(t, "dee", { inviteId });
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Acme HVAC" });
    expect(await approvals(t)).toEqual([]);

    const team = await as(t, "ann").query(api.membership.members.list, {});
    const { membershipId } = team.find(({ userId }) => userId === "dee")!;
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId });
    expect(await me(t, "dee")).toMatchObject({ endedSeat: { workspaceName: "Acme HVAC" }, invites: [] });
    expect(await code(accept(t, "dee", { token: copied }))).toBe("INVITE_REVOKED");
  });
});

describe("where it lets them in", () => {
  test("not a workspace that everyone has left since, unless our staff approve that again", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedWorkspace(t, "Sam's Kitchen", [["sam", "owner"], ["pat", "member"]]);
    const { requestId, copied } = await approved(t, async () => into(workspaceId, "admin"));
    const leave = (who: string) =>
      as(t, who).mutation(api.membership.members.remove, { membershipId: seats[who]! });
    await leave("pat");
    expect(await preview(t, copied)).toMatchObject({ status: "valid" });
    await leave("sam");
    expect(await code(accept(t, "dee", { token: copied }))).toBe("INVITE_REVOKED");
    expect(await me(t, "dee")).toMatchObject({ pendingRequest: { status: "invite_ended" }, invites: [] });
    expect(await approvals(t)).toEqual([]);

    await as(t, "dee").mutation(askAgain, {});
    await approve(t, requestId, into(workspaceId, "admin"));
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member).toMatchObject({ workspaceName: "Sam's Kitchen", role: "admin" });
  });

  test.each([
    ["before", "INVITE_REVOKED"],
    ["since", undefined],
  ])("nor one whose last person deleted their account, when they were approved %s then", async (when, refused) => {
    const t = setup();
    const { workspaceId } = await seedWorkspace(t, "Sam's Kitchen", [["sam", "owner"]]);
    const { requestId, copied } = await approved(t, async () => into(workspaceId, "admin"));
    const sentAt = (await approvals(t)).find((row) => row.requestId === requestId)!.sentAt;
    await pass(t, DAY_MS);
    // Clerk's message comes a day later either way.
    const eventAt = when === "before" ? sentAt + MINUTE : sentAt - MINUTE;
    await t.mutation(internal.membership.clerkEvents.apply, {
      messageId: "late",
      event: { type: "user.deleted", subject: "sam", eventAt },
    });
    expect(await code(accept(t, "dee", { token: copied }))).toBe(refused);
  });

  test.each(["platform", "personal"] as const)("never into a %s workspace that already exists", async (kind) => {
    const t = setup();
    await mirror(t, "dee", "dee@diner.test");
    const requestId = await ask(t);
    const { workspaceId } = await seedWorkspace(t, "Not a company", [["ann", "owner"]]);
    await t.run((ctx) => ctx.db.patch(workspaceId, { kind }));
    expect(await code(approve(t, requestId, into(workspaceId)))).toBe("CLOSED_WORKSPACE");
    expect(await waiting(t)).toMatchObject([{ requestId }]);
    expect(await me(t, "dee")).toMatchObject({ invites: [] });
  });

  test("a new workspace is of the kind they asked for, and a company when they didn't say", async () => {
    const t = setup();
    for (const [who, workspaceKind] of [["dee", "brand"], ["eve", undefined]] as const) {
      await mirror(t, who, `${who}@diner.test`);
      const requestId = await ask(t, who);
      await t.run((ctx) => ctx.db.patch(requestId, { workspaceKind }));
      await approve(t, requestId);
    }
    expect((await workspaces(t)).map(({ kind }) => kind)).toEqual(["brand", "company"]);
  });

  test("a teammate's open invite becomes this one, so there is one to use", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "dee", "dee@acme.test");
    const fromAnn = await invite(t, "ann");
    await approve(t, await ask(t), into(workspaceId, "admin"));
    expect(await listed(t)).toMatchObject([{ inviteId: fromAnn.inviteId, role: "admin" }]);
    expect(await code(accept(t, "dee", { token: fromAnn.token }))).toBe("INVITE_REPLACED");
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member).toMatchObject({ workspaceId, role: "admin" });
  });

  test("a second approval for a new workspace finds the first one, whatever came in between", async () => {
    const t = setup();
    const { requestId, workspaceId } = await approved(t);
    const { workspaceId: acme } = await seedAcme(t);
    await as(t, DAVID).mutation(cancel, { requestId });
    await approve(t, requestId, into(acme));
    await as(t, DAVID).mutation(cancel, { requestId });
    expect((await approve(t, requestId)).workspaceId).toBe(workspaceId);

    // Once someone else has joined it, it isn't Dee's to be given.
    await as(t, DAVID).mutation(cancel, { requestId });
    await mirror(t, "eve", "eve@diner.test");
    await approve(t, await ask(t, "eve"), into(workspaceId, "admin"));
    await takeOffer(t, "eve");
    expect((await approve(t, requestId)).workspaceId).not.toBe(workspaceId);
  });

  test.each([
    ["another name, and it is another company", "Dee's Kitchen", false],
    ["the same name, and it is the same company", "Dee's Diner", true],
  ])("with someone else invited to the first one, approve again under %s", async (_, name, together) => {
    const t = setup();
    const { requestId, workspaceId } = await approved(t);
    await as(t, DAVID).mutation(cancel, { requestId });
    await mirror(t, "eve", "eve@diner.test");
    const eves = await ask(t, "eve");
    await approve(t, eves, into(workspaceId, "admin"));

    // Eve's invite has run out by now, and our staff can still send it again.
    await pass(t, 20 * DAY_MS);
    await approve(t, requestId, { kind: "new_workspace", name });
    await as(t, DAVID).mutation(resend, { requestId: eves });
    await takeOffer(t, "dee");
    await takeOffer(t, "eve");
    const [dee, eve] = [(await me(t, "dee")).member, (await me(t, "eve")).member];
    expect(dee).toMatchObject({ workspaceName: name, role: "owner" });
    expect(eve).toMatchObject({ workspaceId, workspaceName: "Dee's Diner", role: "admin" });
    expect(dee!.workspaceId === eve!.workspaceId).toBe(together);
  });
});
