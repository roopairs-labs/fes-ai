/* The private team beta, client side: what the shell shows for a given
   `membership/access:me` answer, which paths stay reachable while the app is
   invite only, and the team role rules the UI mirrors. The server enforces
   access (membership/guard.ts); this only decides what to draw.

   No React and no Convex imports, so bun tests run it directly. */

export type TeamRole = "owner" | "admin" | "member";
export type AccessMode = "public" | "invite_only";

/** An invite someone can take without its link. */
export type OpenInvite = {
  inviteId: string;
  workspaceName: string;
  inviterName: string | null;
  role: TeamRole;
  expiresAt: number;
};

export type AccessMe = {
  signedIn: boolean;
  /** The host app their session came from, once that has ended. Our backend then
   *  counts them as signed out. */
  endedHostApp?: string;
  /** They have come from a host app before, and our backend hasn't heard from
   *  Clerk yet that this new session is their own. */
  checkingSession?: boolean;
  mode: AccessMode;
  platformAdmin?: boolean;
  member: null | {
    workspaceId: string | null;
    workspaceName: string;
    role: TeamRole;
    email: string;
  };
  /** Their latest access request: "pending", "denied", "invited" (approved, with
   *  an invite to join), "invite_ended" (that invite no longer works) or "approved". */
  pendingRequest: null | { status: string; createdAt: number };
  /** Their confirmed address, or null until Clerk's webhook has confirmed one.
   *  An older backend sends neither this nor the invites. */
  email?: string | null;
  /** Open invites to that address, last sent first. None for someone with a seat. */
  invites?: OpenInvite[];
  /** The workspace they were in last, until they ask for access again or our
   *  staff answer them. An older backend doesn't send it. */
  endedSeat?: null | { workspaceName: string; endedAt: number };
};

export type GateState = "loading" | "error" | "open" | "sign_in" | "invited" | "ended" | "request_access";

/* Shell paths that stay reachable while the app is invite only. Everything
   outside the shell (/connect, /invite/<token>, /about, /pricing, sign-in
   callbacks) never mounts the shell, so the gate never sees it; the list
   here is for shell routes plus a guard if one moves in. */
const GATE_EXEMPT =
  /^\/(request-access|invite|connect|about|pricing|platinum|sso-callback|try|share|doc|visual|artifact-frame|api)(\/|$)/;

export function isGateExempt(pathname: string): boolean {
  return GATE_EXEMPT.test(pathname);
}

/** How long the gate waits for `me` before it says it couldn't check, and for
 *  a new account's address before it shows the request form anyway. */
export const ME_TIMEOUT_MS = 10_000;

/** What the shell shows. Fails closed: nothing but a loading or retry
 *  screen until a fresh `me` says the site is public or the caller is a
 *  member. No cached answer from an earlier visit counts. */
export function accessGate(
  me: AccessMe | undefined,
  {
    authLoading = false,
    failed = false,
    timedOut = false,
  }: { authLoading?: boolean; failed?: boolean; timedOut?: boolean } = {},
): GateState {
  if (me === undefined || authLoading || me.checkingSession) return failed || timedOut ? "error" : "loading";
  if (me.mode === "public") return "open";
  if (!me.signedIn) return "sign_in";
  if (me.member) return "open";
  if (me.invites?.length) return "invited";
  if (me.endedSeat) return "ended";
  /* For a moment after sign-up nobody has confirmed their address, so an invite
     to it can't show yet and the server refuses a request for access. */
  if (me.email === null && !timedOut) return "loading";
  return "request_access";
}

/** The sign-up form's subtitle. Until the mode is known it reads as
 *  invite only, like the server's own default, so nobody is promised
 *  instant access. */
export function signUpSubtitle(mode: AccessMode | undefined): string {
  return mode === "public"
    ? "Spin up a FES AI account in seconds."
    : "Create your account, then request beta access.";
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
 *  owners and admins change roles, and only an owner makes or touches another
 *  owner. Nobody edits their own row here, so the last owner can't demote
 *  themself by accident. */
export function assignableRoles(actor: { userId: string; role: TeamRole }, target: TeamMemberRow): TeamRole[] {
  if (!isTeamAdmin(actor.role) || actor.userId === target.userId) return [];
  if (target.role === "owner" && actor.role !== "owner") return [];
  return actor.role === "owner" ? ["owner", "admin", "member"] : ["admin", "member"];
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

const AS_ROLE: Record<TeamRole, string> = { owner: "an owner", admin: "an admin", member: "a member" };

/** Who asked and as what: "Dana Ortiz invited you to join as a member." */
export function inviteLine(inviterName: string | null | undefined, role: TeamRole): string {
  return inviterName
    ? `${inviterName} invited you to join as ${AS_ROLE[role]}.`
    : `You're invited to join as ${AS_ROLE[role]}.`;
}

/** What the server says about an invite link (membership/invites:preview). */
export type InvitePreview = {
  workspaceName: string;
  /** Who sent it; null when we have no name for them. */
  inviterName: string | null;
  /** In full while the invite is valid, masked after that. */
  email: string;
  role: TeamRole;
  status: string;
  /** The link came from the email itself, so whoever opened it reads that inbox. */
  emailProven?: boolean;
  /** Who is looking, by the email Clerk confirmed to the server. That email
   *  arrives a moment after a new account does: "confirming" until then. */
  viewer: "signed_out" | "confirming" | "invited" | "other";
};

export type InviteState =
  | "loading"
  | "missing"
  | "ready"
  | "sign_in"
  | "confirming"
  | "unconfirmed"
  | "wrong_email"
  | "other_workspace"
  | "seat_taken"
  | "other_account"
  | "expired"
  | "used"
  | "revoked"
  | "replaced"
  | "accepted"
  | "sign_out_failed"
  | "unavailable";

const ACCEPT_ERROR_STATES: Record<string, InviteState> = {
  INVITE_EMAIL_MISMATCH: "wrong_email",
  ALREADY_IN_WORKSPACE: "other_workspace",
  EMAIL_SEAT_TAKEN: "seat_taken",
  INVITE_OTHER_ACCOUNT: "other_account",
  INVITE_USED: "used",
  INVITE_REVOKED: "revoked",
  INVITE_REPLACED: "replaced",
  INVITE_EXPIRED: "expired",
  INVITE_INVALID: "missing",
};

/** The face for an accept failure, by the backend's error code; null
 *  means show the error message on the ready face. */
export function inviteStateForAcceptError(error: unknown): InviteState | null {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
  return typeof code === "string" ? (ACCEPT_ERROR_STATES[code] ?? null) : null;
}

/** Which face the invite page shows. */
export function inviteState({
  preview,
  signedIn,
  accepted = false,
  unavailable = false,
  acceptFailure = null,
  signOutFailed = false,
}: {
  preview: InvitePreview | null | undefined;
  /** By Clerk, which knows before the server does; undefined until it has loaded. */
  signedIn: boolean | undefined;
  accepted?: boolean;
  /** Something failed or is taking too long to load. */
  unavailable?: boolean;
  acceptFailure?: InviteState | null;
  signOutFailed?: boolean;
}): InviteState {
  const waiting = unavailable ? "unavailable" : "loading";
  if (accepted) return "accepted";
  if (signOutFailed) return "sign_out_failed";
  if (preview === undefined) return waiting;
  if (preview === null) return "missing";
  if (preview.status === "expired") return "expired";
  if (preview.status === "revoked") return "revoked";
  if (preview.status === "replaced") return "replaced";
  // From here on the face depends on who is looking.
  if (signedIn === undefined) return waiting;
  if (preview.status === "accepted" || preview.status === "used") return "used";
  if (preview.status !== "valid" && preview.status !== "pending") return "missing";
  if (!signedIn) return "sign_in";
  if (acceptFailure) return acceptFailure;
  if (preview.viewer === "invited") return "ready";
  if (preview.viewer === "other") return "wrong_email";
  if (!unavailable) return "confirming";
  return preview.viewer === "confirming" ? "unconfirmed" : "unavailable";
}

/** What the button on a face does. "home" is the front door, for someone who
 *  may not be on a team; "open" is for someone who is. */
export type InviteAction = "open" | "home" | "sign_in" | "switch_account" | "retry";
type InviteFace = { title: string; body: string; action: InviteAction };
type InviteFaceState = Exclude<InviteState, "loading" | "ready" | "sign_in" | "confirming" | "accepted">;

const INVITE_FACES: Record<InviteFaceState, InviteFace> = {
  missing: {
    title: "Invite not found",
    body: "This invite link isn't valid. Ask someone on the team for a new one.",
    action: "home",
  },
  expired: {
    title: "This invite expired",
    body: "Ask someone on the team for a new link.",
    action: "home",
  },
  used: {
    title: "This invite was already used",
    body: "If that was you, sign in to open FES AI.",
    action: "sign_in",
  },
  revoked: {
    title: "This invite was cancelled",
    body: "Ask someone on the team for a new link.",
    action: "home",
  },
  replaced: {
    title: "There's a newer invite",
    body: "This link was replaced. Check your email for the latest invite, or ask someone on the team for the new link.",
    action: "home",
  },
  unconfirmed: {
    title: "Still confirming your email",
    body: "This can take a few minutes. Keep this page open, or open this link again later.",
    action: "retry",
  },
  wrong_email: {
    title: "Wrong account",
    body: "This invite is for a different email. Switch accounts, or ask for an invite to the email you use.",
    action: "switch_account",
  },
  other_workspace: {
    title: "You're already in another workspace",
    body: "You can be in one workspace at a time. Leave yours first and open this link again, or ask for an invite to a different email.",
    action: "open",
  },
  seat_taken: {
    title: "This email already has a seat",
    body: "Another account with your email is in this workspace. Switch to it, or ask an admin to remove it and try again.",
    action: "switch_account",
  },
  other_account: {
    title: "This invite is for another account",
    body: "It was sent to a different FES AI account with this email. Open FES AI to ask for access yourself.",
    action: "home",
  },
  sign_out_failed: {
    title: "Couldn't sign you out",
    body: "You're still signed in. Check your connection and try again.",
    action: "retry",
  },
  unavailable: {
    title: "Couldn't load this invite",
    body: "Check your connection and try again.",
    action: "retry",
  },
};

/** What a face says and leads to, given who is looking. */
export function inviteFace(
  state: InviteFaceState,
  {
    signedIn,
    accountEmail,
    invitedEmail,
  }: { signedIn: boolean; accountEmail?: string | null; invitedEmail?: string },
): InviteFace {
  const face = INVITE_FACES[state];
  if (state === "used" && signedIn) {
    return { ...face, body: "If that was you, open FES AI to continue.", action: "open" };
  }
  if (state === "wrong_email" && accountEmail && invitedEmail) {
    return {
      ...face,
      body: `You're signed in as ${accountEmail}, and this invite is for ${invitedEmail}. Switch accounts, or ask for an invite to the email you use.`,
    };
  }
  return face;
}

/** The thread a request was made from, read off the current URL. */
export function threadIdFromPath(pathname: string): string | null {
  const match = /^\/thread\/([^/]+)$/.exec(pathname);
  return match ? match[1] : null;
}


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

/** Convex wraps the user-facing message in a diagnostic with request IDs. */
export function teamErrorText(error: unknown, fallback: string): string {
  const message = (error as { data?: { message?: unknown } } | null)?.data?.message;
  return typeof message === "string" && message.trim() ? message : fallback;
}
