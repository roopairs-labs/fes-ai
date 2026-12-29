// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  accessGate,
  assignableRoles,
  canRemoveMember,
  inviteFace,
  inviteLine,
  inviteState,
  inviteStateForAcceptError,
  isAccessError,
  isGateExempt,
  lockedReason,
  signUpSubtitle,
  threadIdFromPath,
  teamErrorText,
  type AccessMe,
  type InvitePreview,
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

  test("a session we haven't heard about yet waits, but not past the limit", () => {
    for (const mode of ["public", "invite_only"] as const) {
      const checking = me({ mode, signedIn: false, checkingSession: true });
      expect(accessGate(checking)).toBe("loading");
      expect(accessGate(checking, { timedOut: true })).toBe("error");
    }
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
  const preview: InvitePreview = {
    workspaceName: "Acme",
    inviterName: "Dana Ortiz",
    email: "jordan@acme.com",
    role: "member",
    status: "valid",
    viewer: "invited",
  };
  test("each server status has its own face", () => {
    expect(inviteState({ preview: undefined, signedIn: false })).toBe("loading");
    expect(inviteState({ preview: undefined, signedIn: false, unavailable: true })).toBe("unavailable");
    expect(inviteState({ preview: null, signedIn: false })).toBe("missing");
    for (const [status, face] of [
      ["expired", "expired"],
      ["accepted", "used"],
      ["used", "used"],
      ["revoked", "revoked"],
      ["replaced", "replaced"],
      ["something new", "missing"],
    ]) {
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
    expect(inviteStateForAcceptError({ data: { code: "INVITE_REPLACED" } })).toBe("replaced");
    expect(inviteStateForAcceptError(new Error("network"))).toBeNull();
    expect(inviteState({ preview, signedIn: true, accepted: true })).toBe("accepted");
  });
  test("a join refused over another seat has its own face", () => {
    expect(inviteStateForAcceptError({ data: { code: "ALREADY_IN_WORKSPACE" } })).toBe("other_workspace");
    expect(inviteStateForAcceptError({ data: { code: "EMAIL_SEAT_TAKEN" } })).toBe("seat_taken");
  });
  test("an invite for another account with this email says so, and leads to the front door", () => {
    const refused = inviteStateForAcceptError({ data: { code: "INVITE_OTHER_ACCOUNT" } });
    expect(inviteState({ preview, signedIn: true, acceptFailure: refused })).toBe("other_account");
    expect(inviteFace("other_account", { signedIn: true })).toMatchObject({
      title: "This invite is for another account",
      action: "home",
    });
  });
  test("until it is known who is looking, only faces that don't depend on it show", () => {
    const face = (status: string, unavailable = false) =>
      inviteState({ preview: { ...preview, status }, signedIn: undefined, unavailable });
    expect(face("expired")).toBe("expired");
    expect(face("revoked")).toBe("revoked");
    expect(face("replaced")).toBe("replaced");
    for (const status of ["valid", "used"]) {
      expect(face(status)).toBe("loading");
      expect(face(status, true)).toBe("unavailable");
    }
  });
  test("signed in with another account: says so before Accept is pressed", () => {
    expect(inviteState({ preview: { ...preview, viewer: "other" }, signedIn: true })).toBe("wrong_email");
  });
  test("signed in, but the server doesn't know the email yet: waits, then says what is slow", () => {
    const waiting = (viewer: InvitePreview["viewer"], unavailable = false) =>
      inviteState({ preview: { ...preview, viewer }, signedIn: true, unavailable });
    expect(waiting("signed_out")).toBe("confirming");
    expect(waiting("confirming")).toBe("confirming");
    expect(waiting("signed_out", true)).toBe("unavailable");
    expect(waiting("confirming", true)).toBe("unconfirmed");
    expect(waiting("invited", true)).toBe("ready");
  });
  test("right after signing out, the server's last answer doesn't count", () => {
    expect(inviteState({ preview, signedIn: false })).toBe("sign_in");
  });
  test("says who invited you, and as what", () => {
    expect(inviteLine(preview.inviterName, preview.role)).toBe("Dana Ortiz invited you to join as a member.");
    expect(inviteLine("Dana Ortiz", "admin")).toBe("Dana Ortiz invited you to join as an admin.");
    expect(inviteLine(null, "owner")).toBe("You're invited to join as an owner.");
  });
  test("a wrong account is told both addresses, once they are known", () => {
    const body = (over: { accountEmail?: string | null; invitedEmail?: string }) =>
      inviteFace("wrong_email", { signedIn: true, ...over }).body;
    expect(body({ accountEmail: "me@home.test", invitedEmail: "jordan@acme.com" })).toBe(
      "You're signed in as me@home.test, and this invite is for jordan@acme.com. Switch accounts, or ask for an invite to the email you use.",
    );
    expect(body({ accountEmail: null })).toMatch(/^This invite is for a different email\./);
  });
  test("access errors are recognized by code or message", () => {
    expect(isAccessError({ data: { code: "NOT_A_MEMBER" }, message: "x" })).toBe(true);
    expect(isAccessError(new Error("[CONVEX Q] Your account does not have access yet."))).toBe(true);
    expect(isAccessError({ data: { code: "FORBIDDEN" } })).toBe(false);
    expect(isAccessError(new Error("timeout"))).toBe(false);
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
});
