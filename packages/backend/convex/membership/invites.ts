import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { emailConfigured } from "../email";
import { siteUrl } from "../site";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { confirmedEmailFor, confirmedEmailOrNull } from "./emailVerification";
import {
  activateSeat,
  activeMembershipFor,
  appError,
  isAccountDeleted,
  isPlatformAdminUserId,
  isReservedEmail,
  membershipError,
  mirroredName,
  normalizeEmail,
  profileFor,
  requireMember,
  roleAtLeast,
  seatStillUses,
  signedInIdentity,
  type MemberContext,
  type Role,
} from "./guard";
import { PERMISSIONS } from "./permissions";
import {
  inviteDeliveryValidator,
  inviteStatusValidator,
  linkStatusValidator,
  roleValidator,
} from "./validators";

/* Invites let a Service Company's owners and admins add their own people.
   Every link carries a random 32-byte token; only its SHA-256 hash is
   stored, so a database read never yields a usable link.

   One invite can have several links: the one `create` returns, one per copy
   taken, and one per email sent (inviteEmail.ts). Only the emailed one proves
   the reader owns the address, so no function here ever returns it. A resend
   starts a new round, and links from earlier rounds stop working. */

/** sentAtOf counts back from an invite's end with this. After a change it's off
 *  for the invites that are already open. */
export const INVITE_TTL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = INVITE_TTL_DAYS * DAY_MS;
/** What a browser's email field takes, with a dot in the domain. Anything
 *  looser lets `Dee<dee@acme.test>` pass as another address than dee's. */
const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,100}$/;

/** Open invites a workspace may have at once, so `list` can show them all. */
export const MAX_OPEN_INVITES = 200;
/** The most `list` shows: the open invites, then expired ones to send again. */
const MAX_LISTED = 300;
/** Copied links one invite keeps; the oldest goes when another is taken. */
const MAX_COPIES = 50;

/** Invite emails in 24 hours: from one workspace, and to one address there. */
export const WORKSPACE_EMAILS_PER_DAY = 100;
export const ADDRESS_EMAILS_PER_DAY = 5;
/** The least time between two emails to the same address. */
export const RESEND_WAIT_MS = 60 * 1000;
/** After this long without an answer an email counts as not confirmed. */
const EMAIL_TIMEOUT_MS = 2 * 60 * 1000;

type ReadCtx = { db: QueryCtx["db"] };
type InviteStatus = "valid" | "expired" | "used" | "revoked";
type LinkStatus = InviteStatus | "replaced";
type FoundInvite = { invite: Doc<"invites">; via: "email" | "copy"; round: number };
type Sending = {
  invitedBy: string;
  /** The access request it answers. Then only the account that asked can use it. */
  accessRequestId?: Id<"accessRequests">;
};

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newInviteToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

export async function hashInviteToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return base64url(new Uint8Array(digest));
}

export function inviteUrlFor(token: string): string {
  return `${siteUrl()}/invite/${token}`;
}

/** "dee@acme.test" -> "d**@acme.test". */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const visible = local.slice(0, 1);
  return `${visible}${"*".repeat(Math.max(2, local.length - 1))}@${domain}`;
}

/** On only when the switch is exactly "on" and email can be sent at all. */
export function inviteEmailReady(): boolean {
  return process.env.FES_INVITE_EMAIL === "on" && emailConfigured();
}

// --- What an invite is worth -------------------------------------------------

export function inviteStatus(invite: Doc<"invites">, now = Date.now()): InviteStatus {
  if (invite.revokedAt) return "revoked";
  if (invite.acceptedAt) return "used";
  if (invite.expiresAt <= now) return "expired";
  return "valid";
}

/** When it was last sent. Sending it again keeps createdAt and moves its end. */
export function sentAtOf(invite: Doc<"invites">): number {
  return invite.expiresAt - INVITE_TTL_MS;
}

export function roundOf(invite: Doc<"invites">): number {
  return invite.round ?? 0;
}

/** Whether someone with the first role may send, change or cancel an invite
 *  at the second. */
function mayInvite(sender: Role, role: Role): boolean {
  const { invite, manageOwners } = PERMISSIONS.team;
  return roleAtLeast(sender, role === "owner" ? manageOwners : invite);
}

/**
 * An invite stands on its sender's right to send it, read at the time of
 * use: a platform admin, or an active seat in that workspace whose role may
 * still invite at this one.
 */
async function senderStillMay(ctx: ReadCtx, invite: Doc<"invites">): Promise<boolean> {
  if (await isAccountDeleted(ctx, invite.invitedBy)) return false;
  if (isPlatformAdminUserId(invite.invitedBy)) return true;
  const seat = await activeMembershipFor(ctx as QueryCtx, invite.invitedBy);
  return seat?.workspaceId === invite.workspaceId && mayInvite(seat.role, invite.role);
}

/** Who an invite comes from: their seat in that workspace, if they have one, and
 *  the name that the email, the invite page and the offer all show. */
export async function inviterOf(ctx: ReadCtx, invite: Doc<"invites">) {
  const seat = await activeMembershipFor(ctx as QueryCtx, invite.invitedBy);
  const teammate = seat?.workspaceId === invite.workspaceId ? seat : null;
  const name = await mirroredName(ctx as QueryCtx, invite.invitedBy);
  return { teammate, name: name ?? teammate?.name ?? null };
}

/** inviteStatus, with an invite whose sender may no longer send it shown as withdrawn. */
export async function currentStatus(
  ctx: ReadCtx,
  invite: Doc<"invites">,
  now = Date.now(),
): Promise<InviteStatus> {
  const status = inviteStatus(invite, now);
  return status === "valid" && !(await senderStillMay(ctx, invite)) ? "revoked" : status;
}

/** Whether this account may use the invite. One that answers an access request
 *  is for the account that asked: someone else may have its address by now. */
async function isFor(ctx: ReadCtx, invite: Doc<"invites">, userId: string): Promise<boolean> {
  if (!invite.accessRequestId) return true;
  const request = await ctx.db.get(invite.accessRequestId);
  return request !== null && (!request.userId || request.userId === userId);
}

// --- Finding invites ---------------------------------------------------------

/** Not used, withdrawn or expired, newest first. */
async function openInvites(
  ctx: ReadCtx,
  workspaceId: Id<"workspaces">,
  now: number,
): Promise<Doc<"invites">[]> {
  return await ctx.db
    .query("invites")
    .withIndex("by_workspaceId_and_acceptedAt_and_revokedAt_and_expiresAt", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("acceptedAt", undefined)
        .eq("revokedAt", undefined)
        .gt("expiresAt", now),
    )
    .order("desc")
    .take(MAX_OPEN_INVITES);
}

/** Invites to this address nobody has used or withdrawn, latest expiry first. */
async function waitingFor(
  ctx: ReadCtx,
  workspaceId: Id<"workspaces">,
  email: string,
): Promise<Doc<"invites">[]> {
  return await ctx.db
    .query("invites")
    .withIndex("by_open_grant", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("email", email)
        .eq("acceptedAt", undefined)
        .eq("revokedAt", undefined),
    )
    .order("desc")
    .take(20);
}

/** The invite to this address that still works, if there is one. */
async function openInviteTo(
  ctx: ReadCtx,
  workspaceId: Id<"workspaces">,
  email: string,
): Promise<Doc<"invites"> | null> {
  for (const invite of await waitingFor(ctx, workspaceId, email)) {
    if ((await currentStatus(ctx, invite)) === "valid") return invite;
  }
  return null;
}

/** The seat here that an address belongs to: the one it was created with, or
 *  one held by whoever uses the address now. */
async function seatWithEmail(
  ctx: ReadCtx,
  workspaceId: Id<"workspaces">,
  email: string,
): Promise<Doc<"memberships"> | null> {
  const seats = await ctx.db
    .query("memberships")
    .withIndex("by_workspace_email", (q) => q.eq("workspaceId", workspaceId).eq("email", email))
    .take(100);
  for (const seat of seats) {
    if (seat.status === "active" && (await seatStillUses(ctx as QueryCtx, seat, email))) return seat;
  }
  const accounts = await ctx.db
    .query("clerkUsers")
    .withIndex("by_primaryEmail", (q) => q.eq("primaryEmail", email))
    .take(10);
  for (const account of accounts) {
    if (account.deleted || !account.primaryEmailVerified) continue;
    const held = await activeMembershipFor(ctx as QueryCtx, account.subject);
    if (held?.workspaceId === workspaceId) return held;
  }
  return null;
}

/** What this account can join with its confirmed address, last sent first, one per workspace. */
export async function openInvitesFor(
  ctx: ReadCtx,
  { userId, email }: { userId: string; email: string },
) {
  const now = Date.now();
  const rows = await ctx.db
    .query("invites")
    .withIndex("by_email_and_acceptedAt_and_revokedAt_and_expiresAt", (q) =>
      q
        .eq("email", normalizeEmail(email))
        .eq("acceptedAt", undefined)
        .eq("revokedAt", undefined)
        .gt("expiresAt", now),
    )
    .order("desc")
    .take(50);
  const open = new Map<Id<"workspaces">, Doc<"invites">>();
  for (const row of rows) {
    if (open.has(row.workspaceId) || !(await isFor(ctx, row, userId))) continue;
    if ((await currentStatus(ctx, row, now)) === "valid") open.set(row.workspaceId, row);
  }
  return await Promise.all(
    [...open.values()].map(async (invite) => ({
      inviteId: invite._id,
      workspaceName: (await ctx.db.get(invite.workspaceId))?.name ?? "",
      inviterName: (await inviterOf(ctx, invite)).name,
      role: invite.role,
      expiresAt: invite.expiresAt,
    })),
  );
}

async function findByToken(ctx: ReadCtx, token: string): Promise<FoundInvite | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const tokenHash = await hashInviteToken(token);
  const first = await ctx.db
    .query("invites")
    .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
    .first();
  if (first) return { invite: first, via: "copy", round: 0 };
  const link = await ctx.db
    .query("inviteLinks")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .first();
  const invite = link && (await ctx.db.get(link.inviteId));
  return invite ? { invite, via: link.via, round: link.round } : null;
}

/** What a link is worth now. "replaced" means a newer invite is open. */
async function linkStatus(ctx: ReadCtx, { invite, round }: FoundInvite): Promise<LinkStatus> {
  const status = await currentStatus(ctx, invite);
  if (status === "used") return status;
  if (status === "valid") return round === roundOf(invite) ? status : "replaced";
  return (await openInviteTo(ctx, invite.workspaceId, invite.email)) ? "replaced" : status;
}

// --- Limits ------------------------------------------------------------------

/** Refuses another open invite past the limit. Invites whose sender may no
 *  longer send them seat nobody, so at the limit those are withdrawn to make room. */
async function requireRoom(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  now: number,
): Promise<void> {
  const open = await openInvites(ctx, workspaceId, now);
  if (open.length < MAX_OPEN_INVITES) return;
  let madeRoom = false;
  for (const invite of open) {
    if (await senderStillMay(ctx, invite)) continue;
    await ctx.db.patch(invite._id, { revokedAt: now });
    madeRoom = true;
  }
  if (!madeRoom) {
    throw appError(
      "TOO_MANY_INVITES",
      `This workspace already has ${MAX_OPEN_INVITES} open invites. Cancel some you no longer need, then try again.`,
    );
  }
}

const isToday = (time: number | undefined) => time !== undefined && time > Date.now() - DAY_MS;

/** Whether the workspace has sent all the invite emails it may in 24 hours. */
async function workspaceEmailsSpent(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
): Promise<boolean> {
  const latest = await ctx.db
    .query("inviteLinks")
    .withIndex("by_workspaceId_and_via", (q) =>
      q.eq("workspaceId", workspaceId).eq("via", "email"),
    )
    .order("desc")
    .take(WORKSPACE_EMAILS_PER_DAY);
  return isToday(latest[WORKSPACE_EMAILS_PER_DAY - 1]?._creationTime);
}

/** The latest invite emails to this address from this workspace, newest first. */
async function emailsTo(ctx: MutationCtx, invite: Doc<"invites">): Promise<number[]> {
  const links = await ctx.db
    .query("inviteLinks")
    .withIndex("by_workspaceId_and_email_and_via", (q) =>
      q.eq("workspaceId", invite.workspaceId).eq("email", invite.email).eq("via", "email"),
    )
    .order("desc")
    .take(ADDRESS_EMAILS_PER_DAY);
  return links.map((link) => link._creationTime);
}

/** Whether today's limits leave no email for this invite. */
export async function emailsSpent(ctx: MutationCtx, invite: Doc<"invites">): Promise<boolean> {
  const sent = await emailsTo(ctx, invite);
  return (
    isToday(sent[ADDRESS_EMAILS_PER_DAY - 1]) ||
    (await workspaceEmailsSpent(ctx, invite.workspaceId))
  );
}

/** Runs before a resend changes anything, so a refusal leaves the last link working. */
async function requireResendAllowed(ctx: MutationCtx, invite: Doc<"invites">): Promise<void> {
  const [latest] = await emailsTo(ctx, invite);
  if (latest !== undefined && latest > Date.now() - RESEND_WAIT_MS) {
    throw appError("RATE_LIMITED", "Wait a minute before sending that again.");
  }
  if (await emailsSpent(ctx, invite)) {
    throw appError(
      "RATE_LIMITED",
      "No more invite emails can go out today. Copy the invite link instead, or try again tomorrow.",
    );
  }
}

// --- Sending -----------------------------------------------------------------

/** Sends the email when it is set up. Otherwise the row says it wasn't sent.
 *  An address invited again right after a cancel waits out the minute. */
async function queueEmail(
  ctx: MutationCtx,
  invite: Doc<"invites">,
  round: number,
): Promise<void> {
  if (!inviteEmailReady()) return;
  const attempt = { inviteId: invite._id, round };
  const [latest = 0] = await emailsTo(ctx, invite);
  const wait = Math.max(0, latest + RESEND_WAIT_MS - Date.now());
  await ctx.db.patch(invite._id, { delivery: { state: "sending" } });
  await ctx.scheduler.runAfter(wait, internal.membership.inviteEmail.send, attempt);
  await ctx.scheduler.runAfter(
    wait + EMAIL_TIMEOUT_MS,
    internal.membership.inviteEmail.giveUp,
    attempt,
  );
}

async function recordSent(ctx: MutationCtx, invite: Doc<"invites">): Promise<void> {
  const { workspaceId, invitedBy, email, role } = invite;
  const sender = { workspaceId, userId: invitedBy };
  await recordWorkspaceEvent(ctx, sender, { kind: "invite_sent", email, role });
}

/** A new round: 14 more days, a new email, and every earlier link stops
 *  working. Whoever renews an invite becomes its sender, and it is for anyone
 *  with the address unless they name the access request it answers. With no
 *  email left today it is still renewed, and the row says the link has to be
 *  copied. */
async function renew(
  ctx: MutationCtx,
  invite: Doc<"invites">,
  { accessRequestId, ...changes }: Sending & { role?: Role },
): Promise<Doc<"invites">> {
  const now = Date.now();
  if (invite.expiresAt <= now) await requireRoom(ctx, invite.workspaceId, now);
  const round = roundOf(invite) + 1;
  await ctx.db.patch(invite._id, {
    ...changes,
    accessRequestId,
    round,
    expiresAt: now + INVITE_TTL_MS,
    delivery: undefined,
  });
  await queueEmail(ctx, invite, round);
  const renewed = (await ctx.db.get(invite._id))!;
  await recordSent(ctx, renewed);
  return renewed;
}

async function takeCopy(ctx: MutationCtx, invite: Doc<"invites">): Promise<string> {
  const copies = await ctx.db
    .query("inviteLinks")
    .withIndex("by_inviteId_and_via", (q) => q.eq("inviteId", invite._id).eq("via", "copy"))
    .take(MAX_COPIES);
  if (copies.length === MAX_COPIES) await ctx.db.delete(copies[0]!._id);
  const token = newInviteToken();
  await ctx.db.insert("inviteLinks", {
    inviteId: invite._id,
    workspaceId: invite.workspaceId,
    email: invite.email,
    tokenHash: await hashInviteToken(token),
    via: "copy",
    round: roundOf(invite),
  });
  return inviteUrlFor(token);
}

/** An address someone typed. One that Clerk has confirmed needs no such check. */
export function cleanEmail(raw: string): string {
  const email = normalizeEmail(raw);
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw appError("INVALID_INPUT", "Enter a valid email address.");
  }
  return email;
}

async function requireNotAMember(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  email: string,
): Promise<void> {
  if (await seatWithEmail(ctx, workspaceId, email)) {
    throw appError("ALREADY_A_MEMBER", `${email} is already a member of this workspace.`);
  }
}

/**
 * Shared with access:decideRequest. Callers check permissions and the address
 * first. An address keeps one waiting invite per workspace, so asking again
 * renews it.
 */
export async function createInviteRow(
  ctx: MutationCtx,
  input: Sending & { workspaceId: Id<"workspaces">; email: string; role: Role },
): Promise<{ inviteId: Id<"invites">; inviteUrl: string; expiresAt: number }> {
  const { workspaceId, role, invitedBy, accessRequestId } = input;
  const email = cleanEmail(input.email);
  await requireNotAMember(ctx, workspaceId, email);
  if (isReservedEmail(email)) {
    throw appError(
      "PLATFORM_ADMIN_EMAIL",
      "Platform admins are seated in the platform workspace automatically.",
    );
  }
  const [waiting] = await waitingFor(ctx, workspaceId, email);
  if (waiting) {
    const invite = await renew(ctx, waiting, { invitedBy, role, accessRequestId });
    return {
      inviteId: invite._id,
      inviteUrl: await takeCopy(ctx, invite),
      expiresAt: invite.expiresAt,
    };
  }
  const token = newInviteToken();
  const now = Date.now();
  await requireRoom(ctx, workspaceId, now);
  const expiresAt = now + INVITE_TTL_MS;
  const inviteId = await ctx.db.insert("invites", {
    workspaceId,
    email,
    role,
    tokenHash: await hashInviteToken(token),
    invitedBy,
    accessRequestId,
    expiresAt,
    createdAt: now,
  });
  const invite = (await ctx.db.get(inviteId))!;
  await queueEmail(ctx, invite, 0);
  await recordSent(ctx, invite);
  return { inviteId, inviteUrl: inviteUrlFor(token), expiresAt };
}

/**
 * Someone just joined with this address, so its other open invites have done
 * their job. Left open, they would seat whoever gets the address next.
 */
async function withdrawSpareInvites(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  email: string,
  now: number,
): Promise<void> {
  const spare = ctx.db
    .query("invites")
    .withIndex("by_open_grant", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("email", email)
        .eq("acceptedAt", undefined)
        .eq("revokedAt", undefined)
        .gt("expiresAt", now),
    );
  for await (const invite of spare) await ctx.db.patch(invite._id, { revokedAt: now });
}

/** Nobody is left in the workspace since `emptySince`. An invite our staff sent
 *  before would still work, and put someone in a workspace without an owner. */
export async function withdrawInvitesTo(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  emptySince: number,
): Promise<void> {
  const now = Date.now();
  for (const invite of await openInvites(ctx, workspaceId, now)) {
    if (sentAtOf(invite) <= emptySince) await ctx.db.patch(invite._id, { revokedAt: now });
  }
}

// --- The inviter's side ------------------------------------------------------

/** An invite in the caller's workspace that they may manage. */
async function loadInvite(
  ctx: MutationCtx,
  member: MemberContext,
  inviteId: Id<"invites">,
): Promise<Doc<"invites">> {
  const invite = await ctx.db.get(inviteId);
  if (!invite || invite.workspaceId !== member.workspaceId) {
    throw appError("NOT_FOUND", "That invite no longer exists.");
  }
  if (!mayInvite(member.role, invite.role)) throw membershipError("FORBIDDEN");
  return invite;
}

/** loadInvite, for changes that only make sense while nobody has used it. */
async function loadWaiting(
  ctx: MutationCtx,
  member: MemberContext,
  inviteId: Id<"invites">,
): Promise<Doc<"invites">> {
  const invite = await loadInvite(ctx, member, inviteId);
  if (invite.acceptedAt) throw appError("INVITE_USED", "They already joined.");
  if (invite.revokedAt) throw appError("INVITE_REVOKED", "That invite was cancelled.");
  return invite;
}

/** For changes to an invite whose link has to work. */
async function requireWorking(ctx: MutationCtx, invite: Doc<"invites">): Promise<void> {
  const status = await currentStatus(ctx, invite);
  if (status === "expired") {
    throw appError("INVITE_EXPIRED", "That invite has expired. Resend it first.");
  }
  if (status !== "valid") {
    throw appError(
      "INVITE_REVOKED",
      "The person who sent that invite can't invite people any more. Resend it first.",
    );
  }
}

/* The next three are shared with approvals.ts. Callers check who is asking,
   and that nobody has used or cancelled the invite. */

/** A new email and 14 more days. Links sent or copied before stop working. */
export async function sendAgain(
  ctx: MutationCtx,
  invite: Doc<"invites">,
  sending: Sending,
): Promise<void> {
  await requireNotAMember(ctx, invite.workspaceId, invite.email);
  if (inviteEmailReady() && (await currentStatus(ctx, invite)) === "valid") {
    await requireResendAllowed(ctx, invite);
  }
  await renew(ctx, invite, sending);
}

/** A link to pass on by hand. Earlier copies keep working until a resend. */
export async function linkFor(ctx: MutationCtx, invite: Doc<"invites">): Promise<string> {
  await requireWorking(ctx, invite);
  return await takeCopy(ctx, invite);
}

export async function cancelInvite(
  ctx: MutationCtx,
  invite: Doc<"invites">,
  cancelledBy: string,
): Promise<void> {
  await ctx.db.patch(invite._id, { revokedAt: Date.now() });
  const canceller = { workspaceId: invite.workspaceId, userId: cancelledBy };
  await recordWorkspaceEvent(ctx, canceller, {
    kind: "invite_cancelled", email: invite.email, role: invite.role,
  });
}

/** An invite as a list shows it. */
export const inviteRowFields = {
  inviteId: v.id("invites"),
  email: v.string(),
  role: roleValidator,
  status: inviteStatusValidator,
  expiresAt: v.number(),
  createdAt: v.number(),
  // The last time it was sent or renewed.
  sentAt: v.number(),
  delivery: v.union(v.object({ state: v.literal("not_sent") }), inviteDeliveryValidator),
};

export async function inviteRow(ctx: QueryCtx, invite: Doc<"invites">, now: number) {
  return {
    inviteId: invite._id,
    email: invite.email,
    role: invite.role,
    status: await currentStatus(ctx, invite, now),
    expiresAt: invite.expiresAt,
    createdAt: invite.createdAt,
    sentAt: sentAtOf(invite),
    delivery: invite.delivery ?? { state: "not_sent" as const },
  };
}

/** Refuses an address whose invite is still open, and hands back that invite's
 *  id when the caller may resend it. One that expired is renewed. */
export const create = mutation({
  args: { email: v.string(), role: roleValidator },
  returns: v.object({
    inviteId: v.id("invites"),
    inviteUrl: v.string(),
    expiresAt: v.number(),
  }),
  handler: async (ctx, { email, role }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.invite });
    if (!mayInvite(member.role, role)) throw membershipError("FORBIDDEN");
    const open = await openInviteTo(ctx, member.workspaceId, normalizeEmail(email));
    if (open) {
      await requireNotAMember(ctx, member.workspaceId, open.email);
      const manages = mayInvite(member.role, open.role);
      throw new ConvexError({
        code: "ALREADY_INVITED",
        message: `${open.email} already has an open invite.${manages ? " To make a new link, revoke that one first." : ""}`,
        ...(manages ? { inviteId: open._id } : {}),
      });
    }
    return await createInviteRow(ctx, {
      workspaceId: member.workspaceId,
      email,
      role,
      invitedBy: member.userId,
    });
  },
});

/** Everyone invited who hasn't joined: every open invite, then expired ones.
 *  "revoked" here means its sender can no longer invite, so it needs a resend.
 *  One to a member is left out, unless it would still raise their role. */
export const list = query({
  args: {},
  returns: v.array(v.object(inviteRowFields)),
  handler: async (ctx) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.invite });
    const rows = await ctx.db
      .query("invites")
      .withIndex("by_workspaceId_and_acceptedAt_and_revokedAt_and_expiresAt", (q) =>
        q
          .eq("workspaceId", member.workspaceId)
          .eq("acceptedAt", undefined)
          .eq("revokedAt", undefined),
      )
      .order("desc")
      .take(MAX_LISTED);
    const now = Date.now();
    const listed = await Promise.all(
      rows.map(async (invite) => {
        const row = await inviteRow(ctx, invite, now);
        const seat = await seatWithEmail(ctx, invite.workspaceId, invite.email);
        if (seat && (row.status !== "valid" || roleAtLeast(seat.role, row.role))) return null;
        return row;
      }),
    );
    return listed.filter((row) => row !== null);
  },
});

export const resend = mutation({
  args: { inviteId: v.id("invites") },
  returns: v.null(),
  handler: async (ctx, { inviteId }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.invite });
    await sendAgain(ctx, await loadWaiting(ctx, member, inviteId), { invitedBy: member.userId });
    return null;
  },
});

/** Changes what the invite grants, and makes the caller its sender. No new
 *  email: the invite page shows the role. */
export const setRole = mutation({
  args: { inviteId: v.id("invites"), role: roleValidator },
  returns: v.null(),
  handler: async (ctx, { inviteId, role }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.invite });
    const invite = await loadWaiting(ctx, member, inviteId);
    await requireWorking(ctx, invite);
    if (!mayInvite(member.role, role)) throw membershipError("FORBIDDEN");
    if (role !== invite.role) {
      await ctx.db.patch(invite._id, { role, invitedBy: member.userId });
      await recordWorkspaceEvent(ctx, member, {
        kind: "invite_role_changed", email: invite.email, from: invite.role, to: role,
      });
    }
    return null;
  },
});

export const copyLink = mutation({
  args: { inviteId: v.id("invites") },
  returns: v.object({ inviteUrl: v.string() }),
  handler: async (ctx, { inviteId }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.invite });
    return { inviteUrl: await linkFor(ctx, await loadWaiting(ctx, member, inviteId)) };
  },
});

export const revoke = mutation({
  args: { inviteId: v.id("invites") },
  returns: v.null(),
  handler: async (ctx, { inviteId }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.invite });
    const invite = await loadInvite(ctx, member, inviteId);
    if (!invite.acceptedAt && !invite.revokedAt) await cancelInvite(ctx, invite, member.userId);
    return null;
  },
});

// --- The invited person's side -----------------------------------------------

/** How the person looking at an invite relates to it. "confirming" lasts
 *  while `accept` would answer EMAIL_NOT_CONFIRMED. */
async function viewerOf(ctx: QueryCtx, invite: Doc<"invites">) {
  const identity = await signedInIdentity(ctx);
  if (!identity) return "signed_out" as const;
  const email = await confirmedEmailOrNull(ctx, identity.subject, identity.email);
  if (!email) return "confirming" as const;
  return email === normalizeEmail(invite.email) ? ("invited" as const) : ("other" as const);
}

/** Shown on /invite/[token] before sign-in. No auth by design: the link is
 *  the credential. A link that no longer works shows a masked address. */
export const preview = query({
  args: { token: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      workspaceName: v.string(),
      inviterName: v.union(v.string(), v.null()),
      email: v.string(),
      role: roleValidator,
      status: linkStatusValidator,
      // The emailed link reached that inbox. A copied one proves nothing, and
      // neither does one whose email was refused.
      emailProven: v.boolean(),
      viewer: v.union(
        v.literal("signed_out"),
        v.literal("confirming"),
        v.literal("invited"),
        v.literal("other"),
      ),
    }),
  ),
  handler: async (ctx, { token }) => {
    const found = await findByToken(ctx, token);
    if (!found) return null;
    const { invite } = found;
    const status = await linkStatus(ctx, found);
    const workspace = await ctx.db.get(invite.workspaceId);
    const refused = invite.delivery?.state === "failed" && invite.delivery.reason === "refused";
    return {
      workspaceName: workspace?.name ?? "",
      inviterName: (await inviterOf(ctx, invite)).name,
      email: status === "valid" ? invite.email : maskEmail(invite.email),
      role: invite.role,
      status,
      emailProven: status === "valid" && found.via === "email" && !refused,
      viewer: await viewerOf(ctx, invite),
    };
  },
});

/**
 * Signed-in invitee joins the workspace, from a link (`token`) or from the
 * offer `access:me` shows them (`inviteId`). Either way the verified primary
 * address mirrored from Clerk must match the invite. Answers with the role
 * they now hold.
 * One-time. Repeating it answers with the seat it granted while the person
 * still holds it; once that seat has ended the link is used up for them too.
 */
export const accept = mutation({
  args: { token: v.optional(v.string()), inviteId: v.optional(v.id("invites")) },
  returns: v.object({ workspaceId: v.id("workspaces"), role: roleValidator }),
  handler: async (ctx, { token, inviteId }) => {
    const identity = await signedInIdentity(ctx);
    if (!identity) throw membershipError("NOT_SIGNED_IN");
    const userId = identity.subject;
    const { name } = await profileFor(ctx, identity);
    let found: FoundInvite | null = null;
    if (token !== undefined) {
      found = await findByToken(ctx, token);
    } else if (inviteId !== undefined) {
      const invite = await ctx.db.get(inviteId);
      found = invite && { invite, via: "copy", round: roundOf(invite) };
    }
    if (!found) throw appError("INVITE_INVALID", "This invite link is not valid.");
    const { invite } = found;

    if (invite.acceptedAt) {
      const seat = invite.acceptedBy === userId ? await activeMembershipFor(ctx, userId) : null;
      if (seat?.workspaceId === invite.workspaceId) {
        return { workspaceId: seat.workspaceId, role: seat.role };
      }
      throw appError("INVITE_USED", "This invite was already used.");
    }
    const status = await linkStatus(ctx, found);
    if (status === "replaced") {
      throw appError("INVITE_REPLACED", "A newer invite replaced this link. Use the latest one.");
    }
    if (status === "revoked") throw appError("INVITE_REVOKED", "This invite was withdrawn.");
    if (status === "expired") {
      throw appError("INVITE_EXPIRED", "This invite has expired. Ask for a new one.");
    }
    const email = await confirmedEmailFor(ctx, userId, identity.email);
    if (email !== normalizeEmail(invite.email)) {
      throw appError(
        "INVITE_EMAIL_MISMATCH",
        "This invite is for a different email address. Sign in with the invited address.",
      );
    }
    if (!(await isFor(ctx, invite, userId))) {
      throw appError(
        "INVITE_OTHER_ACCOUNT",
        "This invite was for another account with this email. Open FES AI to ask for access yourself.",
      );
    }
    if (isReservedEmail(email) || isPlatformAdminUserId(userId)) {
      throw appError(
        "PLATFORM_ADMIN_EMAIL",
        "Platform admins are seated in the platform workspace automatically.",
      );
    }
    const now = Date.now();
    const request = invite.accessRequestId ? await ctx.db.get(invite.accessRequestId) : null;
    // Before the seat, which withdraws every other answer still open.
    await ctx.db.patch(invite._id, { acceptedAt: now, acceptedBy: userId });
    const seat = await activateSeat(ctx, {
      workspaceId: invite.workspaceId,
      userId,
      email,
      // The name on their account, else what they typed to ask for access.
      name: name ?? request?.name,
      role: invite.role,
    });
    // Already in this workspace: keep the higher role.
    const role = roleAtLeast(seat.role, invite.role) ? seat.role : invite.role;
    if (role !== seat.role) {
      await ctx.db.patch(seat._id, { role, updatedAt: now });
      // The sender gave them the role, so the audit log names the sender.
      const sender = { workspaceId: invite.workspaceId, userId: invite.invitedBy };
      await recordWorkspaceEvent(ctx, sender, {
        kind: "role_changed", userId, from: seat.role, to: role,
      });
    }
    await withdrawSpareInvites(ctx, invite.workspaceId, email, now);
    return { workspaceId: invite.workspaceId, role };
  },
});
