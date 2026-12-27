// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { InviteRow } from "./team-api";
import { inviteActions, inviteLine, openInviteFrom } from "./team-list";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 27, 12).getTime();
const invite = (fields: Partial<InviteRow> = {}): InviteRow => ({
  inviteId: "i1" as InviteRow["inviteId"],
  email: "dee@acme.test",
  role: "member",
  status: "valid",
  createdAt: NOW - 3 * DAY,
  sentAt: NOW - 3 * DAY,
  expiresAt: NOW + 11 * DAY,
  delivery: { state: "sent", at: NOW - 3 * DAY },
  alreadyMember: false,
  ...fields,
});
const failed = (reason: "refused" | "unconfirmed" | "daily_limit") =>
  invite({ delivery: { state: "failed", at: NOW, reason } });

describe("inviteLine", () => {
  const line = (row: InviteRow, emailOn = true) => inviteLine(row, emailOn, NOW);

  test("gives the date it was sent, with the year once that isn't this one", () => {
    expect(line(invite())).toEqual({ badge: "Invited", text: "Sent Dec 24", tone: "plain" });
    expect(line(invite({ delivery: { state: "sent", at: new Date(2025, 11, 30).getTime() } })).text).toBe(
      "Sent Dec 30, 2025",
    );
  });

  test("says sent only when the email service took it", () => {
    const others = [
      invite({ delivery: { state: "sending" } }),
      invite({ delivery: { state: "not_sent" } }),
      failed("refused"),
      failed("unconfirmed"),
      failed("daily_limit"),
      invite({ status: "expired" }),
      invite({ status: "revoked" }),
      invite({ alreadyMember: true }),
    ];
    for (const row of others) {
      for (const emailOn of [true, false]) expect(line(row, emailOn).text).not.toMatch(/^Sent /);
    }
  });

  test("a failure names a way on that the row offers", () => {
    for (const row of [failed("refused"), failed("unconfirmed"), failed("daily_limit"), invite({ delivery: { state: "not_sent" } })]) {
      expect(line(row)).toMatchObject({ badge: "Invited", tone: "warning" });
      expect(line(row).text).toContain("opy the link");
      expect(inviteActions("admin", row, true)).toMatchObject({ copyLink: true, resend: "Resend" });
    }
  });

  test("without email set up, it asks for the link to be passed on, also after an email that failed", () => {
    for (const row of [invite({ delivery: { state: "not_sent" } }), failed("refused"), failed("daily_limit")]) {
      expect(line(row, false)).toEqual({
        badge: "Invited",
        text: "Invited Dec 24. Email isn't set up, so send them the link.",
        tone: "plain",
      });
    }
  });

  test("expired, a sender who lost the role, and someone who already joined", () => {
    expect(line(invite({ status: "expired", expiresAt: NOW - DAY }))).toMatchObject({
      badge: "Expired",
      text: "Stopped working Dec 26.",
    });
    expect(line(invite({ status: "revoked" })).badge).toBe("Stopped");
    expect(line(invite({ alreadyMember: true })).text).toBe("Already a member, so you can cancel this.");
  });
});

describe("inviteActions", () => {
  const NOTHING = { roles: [], resend: null, copyLink: false, cancel: false };

  test("a member may do nothing, and only an owner touches an owner's invite", () => {
    expect(inviteActions("member", invite(), true)).toEqual(NOTHING);
    expect(inviteActions("admin", invite({ role: "owner" }), true)).toEqual(NOTHING);
    expect(inviteActions("owner", invite({ role: "owner" }), true).cancel).toBe(true);
  });

  test("an open one: change role, resend, copy, cancel", () => {
    expect(inviteActions("admin", invite(), true)).toEqual({
      roles: ["admin", "member"],
      resend: "Resend",
      copyLink: true,
      cancel: true,
    });
    // Nothing to send again while email is off: the link still works.
    expect(inviteActions("admin", invite(), false).resend).toBeNull();
  });

  test("one that stopped working is sent again or cancelled, since the server refuses the rest", () => {
    for (const status of ["expired", "revoked"] as const) {
      expect(inviteActions("admin", invite({ status }), true)).toEqual({ ...NOTHING, resend: "Resend", cancel: true });
      expect(inviteActions("admin", invite({ status }), false).resend).toBe("Renew");
    }
  });

  test("someone who already joined can only be cancelled, whatever state it's in", () => {
    for (const status of ["valid", "expired", "revoked"] as const) {
      expect(inviteActions("owner", invite({ status, alreadyMember: true }), true)).toEqual({ ...NOTHING, cancel: true });
    }
  });
});

describe("openInviteFrom", () => {
  const refusal = (data: unknown) => Object.assign(new Error("refused"), { data });

  test("reads the open invite from the server's refusal, when the caller may manage it", () => {
    expect(openInviteFrom(refusal({ code: "ALREADY_INVITED", message: "…", inviteId: "i9" }))).toEqual({
      inviteId: "i9" as InviteRow["inviteId"],
    });
    expect(openInviteFrom(refusal({ code: "ALREADY_INVITED", message: "…" }))).toEqual({ inviteId: null });
  });

  test("is null for any other failure", () => {
    for (const error of [refusal({ code: "ALREADY_A_MEMBER" }), new Error("offline"), null, undefined]) {
      expect(openInviteFrom(error)).toBeNull();
    }
  });
});
