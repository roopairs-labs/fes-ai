// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  accessGate,
  assignableRoles,
  canRemoveMember,
  inviteState,
  isAccessError,
  isGateExempt,
  lockedReason,
  maskEmail,
  threadIdFromPath,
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

  test("not loaded waits, unless this browser last saw a public site or me itself failed", () => {
    expect(accessGate(undefined)).toBe("loading");
    expect(accessGate(undefined, { lastMode: "public" })).toBe("open");
    expect(accessGate(undefined, { lastMode: "invite_only" })).toBe("loading");
    expect(accessGate(undefined, { failed: true })).toBe("open");
    expect(accessGate(undefined, { slow: true })).toBe("open");
    expect(accessGate(undefined, { slow: true, lastMode: "invite_only" })).toBe("loading");
    expect(accessGate(me({ member }), { authLoading: true, lastMode: "invite_only" })).toBe("loading");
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
    expect(assignableRoles(owner, row("o2", "owner"))).toEqual(["admin", "member"]);
    expect(canRemoveMember(owner, row("o2", "owner"))).toBe(true);
    expect(assignableRoles(owner, row("o", "owner"))).toEqual([]);
    expect(canRemoveMember(owner, row("o", "owner"))).toBe(false);
    expect(lockedReason(owner, row("o", "owner"))).toBe("This is you.");
  });
});

describe("invite states", () => {
  const preview = { workspaceName: "Acme", email: "Jo@Acme.com", role: "member" as const, status: "valid" };
  test("each server status has its own face", () => {
    expect(inviteState({ preview: undefined, signedIn: false, userEmails: [] })).toBe("loading");
    expect(inviteState({ preview: undefined, signedIn: false, userEmails: [], unavailable: true })).toBe("unavailable");
    expect(inviteState({ preview: null, signedIn: false, userEmails: [] })).toBe("missing");
    for (const [status, face] of [["expired", "expired"], ["accepted", "used"], ["used", "used"], ["revoked", "revoked"]]) {
      expect(inviteState({ preview: { ...preview, status }, signedIn: true, userEmails: ["jo@acme.com"] })).toBe(face);
    }
  });
  test("pending: sign in first, then the email must match (case-insensitive)", () => {
    expect(inviteState({ preview, signedIn: false, userEmails: [] })).toBe("sign_in");
    expect(inviteState({ preview, signedIn: true, userEmails: ["jo@acme.com"] })).toBe("ready");
    expect(inviteState({ preview, signedIn: true, userEmails: ["other@acme.com"] })).toBe("wrong_email");
    expect(inviteState({ preview, signedIn: true, userEmails: [], accepted: true })).toBe("accepted");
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
