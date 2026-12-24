/* The private team beta, client side: what the shell shows for a given
   `membership/access:me` answer, which paths stay reachable while the app is
   invite only, and the team role rules the UI mirrors. The server enforces
   access (membership/guard.ts); this only decides what to draw.

   No React and no Convex imports, so bun tests run it directly. */

export type TeamRole = "owner" | "admin" | "member";
export type AccessMode = "public" | "invite_only";

export type AccessMe = {
  signedIn: boolean;
  mode: AccessMode;
  platformAdmin?: boolean;
  member: null | {
    workspaceId: string;
    workspaceName: string;
    role: TeamRole;
    email: string;
  };
  pendingRequest: null | { status: string; createdAt: number };
};

export type GateState = "loading" | "open" | "sign_in" | "request_access";

/* Shell paths that stay reachable while the app is invite only. Everything
   outside the shell (/connect, /invite/<token>, /about, /pricing, sign-in
   callbacks, shared links) never mounts the shell, so the gate never sees
   it; the list here is for shell routes plus a guard if one moves in. */
const GATE_EXEMPT =
  /^\/(request-access|invite|connect|about|pricing|platinum|sso-callback|try|share|doc|visual|artifact-frame|api)(\/|$)/;

export function isGateExempt(pathname: string): boolean {
  return GATE_EXEMPT.test(pathname);
}

/** What the shell shows. Public mode never gates once `me` is known. */
export function accessGate(
  me: AccessMe | undefined,
  {
    authLoading = false,
    lastMode = null,
    failed = false,
    slow = false,
  }: { authLoading?: boolean; lastMode?: AccessMode | null; failed?: boolean; slow?: boolean } = {},
): GateState {
  /* `me` itself failed (a deployment without the membership module):
     nothing to gate on, so the app behaves as it always has. */
  if (failed && me === undefined) return "open";
  /* `me` is taking long (a slow or unreachable backend): don't trade the
     app for an endless spinner unless this browser knows the site is
     invite only. Shell queries that refuse a non-member are swallowed by
     the error boundaries (isAccessError) and the gate swaps in when `me`
     arrives. */
  if (slow && me === undefined && lastMode !== "invite_only") return "open";
  /* Not loaded yet: wait, so no other query runs for a non-member (in
     invite only mode every other function refuses them). A browser that
     last saw this deployment public goes straight in. */
  if (me === undefined || authLoading) return lastMode === "public" ? "open" : "loading";
  if (me.mode === "public") return "open";
  if (!me.signedIn) return "sign_in";
  return me.member ? "open" : "request_access";
}

export function isTeamAdmin(role: TeamRole | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export const ROLE_LABELS: Record<TeamRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

export type TeamMemberRow = {
  membershipId: string;
  userId: string;
  name?: string | null;
  email: string;
  role: TeamRole;
};

/** Roles the actor may give this member, or [] when the row is locked. Only
 *  owners and admins change roles, and only to admin or member (the backend's
 *  grantable roles; ownership isn't handed out from this table). Only an
 *  owner touches another owner, and nobody edits their own row here, so the
 *  last owner can't demote themself by accident. */
export function assignableRoles(actor: { userId: string; role: TeamRole }, target: TeamMemberRow): TeamRole[] {
  if (!isTeamAdmin(actor.role) || actor.userId === target.userId) return [];
  if (target.role === "owner" && actor.role !== "owner") return [];
  return ["admin", "member"];
}

export function canRemoveMember(actor: { userId: string; role: TeamRole }, target: TeamMemberRow): boolean {
  if (!isTeamAdmin(actor.role) || actor.userId === target.userId) return false;
  return target.role !== "owner" || actor.role === "owner";
}

/** Why a row's controls are off, in words the table shows. */
export function lockedReason(actor: { userId: string; role: TeamRole }, target: TeamMemberRow): string | null {
  if (!isTeamAdmin(actor.role)) return null;
  if (actor.userId === target.userId) return "This is you.";
  if (target.role === "owner" && actor.role !== "owner") return "Only an owner can change an owner.";
  return null;
}

/** "jo***@example.com": enough to recognize, not enough to harvest. */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const shown = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${shown}***${email.slice(at)}`;
}

export type InvitePreview = {
  workspaceName: string;
  email: string;
  role: TeamRole;
  status: string;
};

export type InviteState =
  | "loading"
  | "missing"
  | "ready"
  | "sign_in"
  | "wrong_email"
  | "expired"
  | "used"
  | "revoked"
  | "accepted"
  | "unavailable";

/** Which face the invite page shows. */
export function inviteState({
  preview,
  signedIn,
  userEmails,
  accepted = false,
  unavailable = false,
}: {
  preview: InvitePreview | null | undefined;
  signedIn: boolean;
  userEmails: string[];
  accepted?: boolean;
  /** The preview failed or is taking too long to load. */
  unavailable?: boolean;
}): InviteState {
  if (accepted) return "accepted";
  if (preview === undefined) return unavailable ? "unavailable" : "loading";
  if (preview === null) return "missing";
  if (preview.status === "expired") return "expired";
  if (preview.status === "accepted" || preview.status === "used") return "used";
  if (preview.status === "revoked") return "revoked";
  // The backend says "valid"; "pending" is accepted too.
  if (preview.status !== "valid" && preview.status !== "pending") return "missing";
  if (!signedIn) return "sign_in";
  const want = preview.email.trim().toLowerCase();
  return userEmails.some((email) => email.trim().toLowerCase() === want) ? "ready" : "wrong_email";
}

export const INVITE_COPY: Record<Exclude<InviteState, "loading" | "ready" | "sign_in">, { title: string; body: string }> = {
  missing: { title: "Invite not found", body: "This invite link isn't valid. Ask the person who invited you for a new one." },
  expired: { title: "This invite expired", body: "Ask the person who invited you to send a new link." },
  used: { title: "This invite was already used", body: "If that was you, sign in and you're all set." },
  revoked: { title: "This invite was cancelled", body: "Ask the person who invited you for a new link." },
  wrong_email: {
    title: "Wrong account",
    body: "This invite is for a different email. Sign out and sign in with the invited email.",
  },
  accepted: { title: "You're in", body: "Welcome to the team." },
  unavailable: { title: "Couldn't load this invite", body: "Check your connection and refresh to try again." },
};

/** The thread a request was made from, read off the current URL. */
export function threadIdFromPath(pathname: string): string | null {
  const match = /^\/thread\/([^/]+)$/.exec(pathname);
  return match ? match[1] : null;
}

export const ACCESS_MODE_KEY = "fes:access-mode";

const ACCESS_CODES = new Set(["NOT_A_MEMBER", "NOT_SIGNED_IN"]);

/** A Convex error that means "not on a team (any more)": the gate handles
 *  it, so error boundaries stay quiet instead of drawing a crash. */
export function isAccessError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const data = (error as { data?: unknown }).data;
  if (data && typeof data === "object" && ACCESS_CODES.has(String((data as { code?: unknown }).code))) return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && /NOT_A_MEMBER|does not have access yet/.test(message);
}
