// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  accessGate,
  assignableRoles,
  canRemoveMember,
  displayInviteEmail,
  inviteState,
  inviteStateForAcceptError,
  isAccessError,
  isGateExempt,
  lockedReason,
  maskEmail,
  isInvitePath,
  signUpSubtitle,
  threadIdFromPath,
  teamErrorText,
  type AccessMe,
  type TeamMemberRow,
} from "./team-access";

const member = { workspaceId: "w1", workspaceName: "Acme Kitchens", role: "member" as const, email: "a@acme.com" };
const me = (over: Partial<AccessMe>): AccessMe => ({
  signedIn: true,
  mode: "invite_only",
  member: null,
  pendingRequest: null,
  ...over,
});

describe("access gate", () => {
  test("public mode never gates, signed in or out, member or not", () => {
    expect(accessGate(me({ mode: "public", signedIn: false }))).toBe("open");
    expect(accessGate(me({ mode: "public", signedIn: true }))).toBe("open");
    expect(accessGate(me({ mode: "public", member }))).toBe("open");
  });

  test("invite only: signed out sees sign in, non-member sees request access, member gets in", () => {
    expect(accessGate(me({ signedIn: false }))).toBe("sign_in");
    expect(accessGate(me({}))).toBe("request_access");
    expect(accessGate(me({ pendingRequest: { status: "pending", createdAt: 1 } }))).toBe("request_access");
    expect(accessGate(me({ member }))).toBe("open");
  });

  test("an open invite comes before the request form, whatever became of an earlier request", () => {
    const invites = [
      { inviteId: "i1", workspaceName: "Acme Kitchens", inviterName: null, role: "member" as const, expiresAt: 2 },
    ];
    for (const status of [null, "pending", "denied", "approved"]) {
      const pendingRequest = status ? { status, createdAt: 1 } : null;
      expect(accessGate(me({ email: "a@acme.com", pendingRequest, invites }))).toBe("invited");
    }
    expect(accessGate(me({ email: "a@acme.com", invites: [] }))).toBe("request_access");
    expect(accessGate(me({ email: "a@acme.com", invites, member }))).toBe("open");
    expect(accessGate(me({ email: "a@acme.com", invites, mode: "public" }))).toBe("open");
  });

  test("a seat that ended comes before the request form, and an open invite before that", () => {
    const endedSeat = { workspaceName: "Acme Kitchens", endedAt: 1 };
    const invites = [
      { inviteId: "i1", workspaceName: "Acme Kitchens", inviterName: null, role: "member" as const, expiresAt: 2 },
    ];
    expect(accessGate(me({ endedSeat }))).toBe("ended");
    expect(accessGate(me({ endedSeat, email: null }))).toBe("ended");
    expect(accessGate(me({ endedSeat, pendingRequest: { status: "approved", createdAt: 0 } }))).toBe("ended");
    expect(accessGate(me({ endedSeat, invites }))).toBe("invited");
    expect(accessGate(me({ endedSeat: null }))).toBe("request_access");
    expect(accessGate(me({ endedSeat, member }))).toBe("open");
    expect(accessGate(me({ endedSeat, mode: "public" }))).toBe("open");
  });

  test("just signed up: waits for the address to be confirmed, but not past the limit", () => {
    const unconfirmed = me({ email: null, invites: [] });
    expect(accessGate(unconfirmed)).toBe("loading");
    expect(accessGate(unconfirmed, { timedOut: true })).toBe("request_access");
    expect(accessGate({ ...unconfirmed, member })).toBe("open");
    expect(accessGate({ ...unconfirmed, signedIn: false })).toBe("sign_in");
  });

  test("slow: still loading shows only the loading screen", () => {
    expect(accessGate(undefined)).toBe("loading");
    expect(accessGate(me({ mode: "public" }), { authLoading: true })).toBe("loading");
  });

  test("error or timeout fails closed to the retry screen, never the app", () => {
    expect(accessGate(undefined, { failed: true })).toBe("error");
    expect(accessGate(undefined, { timedOut: true })).toBe("error");
    expect(accessGate(undefined, { authLoading: true, timedOut: true })).toBe("error");
  });

  test("a fresh answer wins over a timeout that fired first", () => {
    expect(accessGate(me({ mode: "public" }), { timedOut: true })).toBe("open");
    expect(accessGate(me({}), { timedOut: true })).toBe("request_access");
  });

  test("stale cache: no stored mode can open the app (the gate takes no cached input)", () => {
    // @ts-expect-error lastMode is gone on purpose; a stale "public" must not matter.
    expect(accessGate(undefined, { lastMode: "public" })).toBe("loading");
    const src = readFileSync(new URL("./team-access.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/localStorage|lastMode/);
  });

  test("public to invite only: the next me answer closes the app for a non-member", () => {
    const sequence = [me({ mode: "public" }), me({ mode: "invite_only" }), me({ mode: "invite_only", signedIn: false })];
    expect(sequence.map((value) => accessGate(value))).toEqual(["open", "request_access", "sign_in"]);
    expect(accessGate(me({ mode: "invite_only", member }))).toBe("open");
  });

  test("request access, invites, connect and public pages stay reachable", () => {
    for (const path of ["/request-access", "/invite/abc", "/connect", "/about/features", "/pricing", "/sso-callback"]) {
      expect(isGateExempt(path)).toBe(true);
    }
    for (const path of ["/", "/thread/x", "/team", "/requests", "/settings", "/invitations"]) {
      expect(isGateExempt(path)).toBe(false);
    }
  });
});

describe("team role rules", () => {
  const owner = { userId: "o", role: "owner" as const };
  const admin = { userId: "a", role: "admin" as const };
  const plain = { userId: "m", role: "member" as const };
  const row = (userId: string, role: TeamMemberRow["role"]): TeamMemberRow => ({
    membershipId: `ms_${userId}`,
    userId,
    email: `${userId}@acme.com`,
    role,
  });

  test("members can't change anyone", () => {
    expect(assignableRoles(plain, row("x", "member"))).toEqual([]);
    expect(canRemoveMember(plain, row("x", "member"))).toBe(false);
  });

  test("admins manage members and admins but not owners", () => {
    expect(assignableRoles(admin, row("x", "member"))).toEqual(["admin", "member"]);
    expect(assignableRoles(admin, row("o", "owner"))).toEqual([]);
    expect(canRemoveMember(admin, row("o", "owner"))).toBe(false);
    expect(lockedReason(admin, row("o", "owner"))).toBe("Only an owner can change an owner.");
  });

  test("owners manage everyone but themself", () => {
    expect(assignableRoles(owner, row("o2", "owner"))).toEqual(["owner", "admin", "member"]);
    expect(assignableRoles(owner, row("x", "member"))).toEqual(["owner", "admin", "member"]);
    expect(canRemoveMember(owner, row("o2", "owner"))).toBe(true);
    expect(assignableRoles(owner, row("o", "owner"))).toEqual([]);
    expect(canRemoveMember(owner, row("o", "owner"))).toBe(false);
    expect(lockedReason(owner, row("o", "owner"))).toBe("This is you.");
  });
});

describe("invite states", () => {
  const preview = { workspaceName: "Acme", email: "j*****@acme.com", role: "member" as const, status: "valid" };
  test("each server status has its own face", () => {
    expect(inviteState({ preview: undefined, signedIn: false })).toBe("loading");
    expect(inviteState({ preview: undefined, signedIn: false, unavailable: true })).toBe("unavailable");
    expect(inviteState({ preview: null, signedIn: false })).toBe("missing");
    for (const [status, face] of [["expired", "expired"], ["accepted", "used"], ["used", "used"], ["revoked", "revoked"]]) {
      expect(inviteState({ preview: { ...preview, status }, signedIn: true })).toBe(face);
    }
  });
  test("valid: sign in first, then Accept; a refused accept picks the right face", () => {
    expect(inviteState({ preview, signedIn: false })).toBe("sign_in");
    expect(inviteState({ preview, signedIn: true })).toBe("ready");
    const mismatch = inviteStateForAcceptError({ data: { code: "INVITE_EMAIL_MISMATCH" } });
    expect(mismatch).toBe("wrong_email");
    expect(inviteState({ preview, signedIn: true, acceptFailure: mismatch })).toBe("wrong_email");
    expect(inviteStateForAcceptError({ data: { code: "INVITE_EXPIRED" } })).toBe("expired");
    expect(inviteStateForAcceptError({ data: { code: "INVITE_USED" } })).toBe("used");
    expect(inviteStateForAcceptError({ data: { code: "INVITE_REVOKED" } })).toBe("revoked");
    expect(inviteStateForAcceptError(new Error("network"))).toBeNull();
    expect(inviteState({ preview, signedIn: true, accepted: true })).toBe("accepted");
  });
  test("a join refused over another seat has its own face", () => {
    expect(inviteStateForAcceptError({ data: { code: "ALREADY_IN_WORKSPACE" } })).toBe("other_workspace");
    expect(inviteStateForAcceptError({ data: { code: "EMAIL_SEAT_TAKEN" } })).toBe("seat_taken");
  });
  test("until it is known who is looking, only faces that don't depend on it show", () => {
    const face = (status: string, unavailable = false) =>
      inviteState({ preview: { ...preview, status }, signedIn: undefined, unavailable });
    expect(face("expired")).toBe("expired");
    expect(face("revoked")).toBe("revoked");
    for (const status of ["valid", "used"]) {
      expect(face(status)).toBe("loading");
      expect(face(status, true)).toBe("unavailable");
    }
  });
  test("signed in but never confirmed: ends on a retry, not on an Accept that can't work", () => {
    const waiting = { preview, signedIn: true, confirmed: false };
    expect(inviteState(waiting)).toBe("ready");
    expect(inviteState({ ...waiting, unavailable: true })).toBe("unavailable");
    expect(inviteState({ ...waiting, confirmed: true, unavailable: true })).toBe("ready");
  });
  test("an already masked email is shown as sent", () => {
    expect(displayInviteEmail("jo***@acme.com")).toBe("jo***@acme.com");
    expect(displayInviteEmail("jordan@acme.com")).toBe("jo***@acme.com");
  });
  test("access errors are recognized by code or message", () => {
    expect(isAccessError({ data: { code: "NOT_A_MEMBER" }, message: "x" })).toBe(true);
    expect(isAccessError(new Error("[CONVEX Q] Your account does not have access yet."))).toBe(true);
    expect(isAccessError({ data: { code: "FORBIDDEN" } })).toBe(false);
    expect(isAccessError(new Error("timeout"))).toBe(false);
  });
  test("masks the invited email", () => {
    expect(maskEmail("jordan@acme.com")).toBe("jo***@acme.com");
    expect(maskEmail("j@acme.com")).toBe("j***@acme.com");
    expect(maskEmail("bad")).toBe("***");
  });
  test("reads the thread id off a thread URL only", () => {
    expect(threadIdFromPath("/thread/abc")).toBe("abc");
    expect(threadIdFromPath("/thread/abc/x")).toBeNull();
    expect(threadIdFromPath("/")).toBeNull();
  });
});

test("team actions show the application error, never raw request diagnostics", () => {
  const failure = Object.assign(new Error("[CONVEX] Server Error"), {
    data: { code: "LAST_OWNER", message: "A workspace needs at least one owner." },
  });
  expect(teamErrorText(failure, "Retry")).toBe(failure.data.message);
  for (const err of [null, new Error("raw request"), { data: { message: "" } }]) {
    expect(teamErrorText(err, "Retry")).toBe("Retry");
  }
});

describe("sign-up subtitle", () => {
  test("invite only tells people to request beta access after signing up", () => {
    expect(signUpSubtitle("invite_only")).toBe("Create your account, then request beta access.");
  });

  test("the open product keeps the quick sign-up line", () => {
    expect(signUpSubtitle("public")).toBe("Spin up a FES AI account in seconds.");
  });

  test("before the mode loads it never promises instant access", () => {
    expect(signUpSubtitle(undefined)).toBe("Create your account, then request beta access.");
  });

  test("an invite link says how to join instead of asking for beta access", () => {
    for (const mode of ["invite_only", "public", undefined] as const) {
      expect(signUpSubtitle(mode, true)).toBe("Use the email you were invited with to join the team.");
    }
  });

  test("only invite links count as invite paths", () => {
    expect(isInvitePath("/invite/abc")).toBe(true);
    expect(isInvitePath("/invite")).toBe(false);
    expect(isInvitePath("/request-access")).toBe(false);
    expect(isInvitePath(null)).toBe(false);
  });
});

