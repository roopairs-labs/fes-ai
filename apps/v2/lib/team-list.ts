/* What the Team list says and offers for one person or one invite. The server
   decides (membership/members.ts and invites.ts); this only picks what to
   draw. No React and no Convex imports, so bun tests run it directly. */

import type { InviteRow } from "./team-api";
import { isTeamAdmin, type TeamRole } from "./team-access";

/** One line per role, for the role picker. */
export const ROLE_DETAILS: Record<TeamRole, string> = {
  owner: "Can do everything, including change or remove other owners.",
  admin: "Can invite people, change roles and approve orders.",
  member: "Can use chats, orders and requests.",
};

/** Roles an invite can give. Ownership is for people who already joined. */
export const INVITE_ROLES = ["admin", "member"] as const satisfies readonly TeamRole[];
export type InviteRole = (typeof INVITE_ROLES)[number];

export type InviteLine = {
  badge: string;
  text: string;
  tone: "plain" | "busy" | "warning";
};

const date = (ms: number, now: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });

/** Where an invite stands. It never says sent unless the email service took it. */
export function inviteLine(invite: InviteRow, emailOn: boolean, now = Date.now()): InviteLine {
  if (invite.alreadyMember) {
    return { badge: "Invited", text: "Already a member, so you can cancel this.", tone: "plain" };
  }
  if (invite.status === "expired") {
    return { badge: "Expired", text: `Stopped working ${date(invite.expiresAt, now)}.`, tone: "warning" };
  }
  if (invite.status !== "valid") {
    return {
      badge: "Stopped",
      text: "The person who sent it can't invite people any more.",
      tone: "warning",
    };
  }
  const invited = (text: string, tone: InviteLine["tone"]) => ({ badge: "Invited", text, tone });
  const { delivery } = invite;
  if (delivery.state === "sending") return invited("Sending the email…", "busy");
  if (delivery.state === "sent") return invited(`Sent ${date(delivery.at, now)}`, "plain");
  if (delivery.state === "not_sent") {
    return emailOn
      ? invited("Not emailed yet. Resend it, or copy the link.", "warning")
      : invited(`Invited ${date(invite.sentAt, now)}. Email isn't set up, so send them the link.`, "plain");
  }
  if (delivery.reason === "daily_limit") {
    return invited("Not emailed: today's limit is used up. Copy the link, or resend it tomorrow.", "warning");
  }
  if (delivery.reason === "unconfirmed") {
    return invited("We can't tell if the email went out. Resend it, or copy the link.", "warning");
  }
  return invited("The email wasn't sent. Resend it, or copy the link.", "warning");
}

export type InviteActions = {
  /** Empty when the role can't be changed. */
  roles: readonly InviteRole[];
  /** A new link and 14 more days, by email when that is set up. */
  resend: "Resend" | "Renew" | null;
  copyLink: boolean;
  cancel: boolean;
};

const NOTHING: InviteActions = { roles: [], resend: null, copyLink: false, cancel: false };

/** What someone with this role may do with an invite, in its present state. */
export function inviteActions(viewer: TeamRole, invite: InviteRow, emailOn: boolean): InviteActions {
  if (!isTeamAdmin(viewer) || (invite.role === "owner" && viewer !== "owner")) return NOTHING;
  if (invite.alreadyMember) return { ...NOTHING, cancel: true };
  if (invite.status !== "valid") {
    return { ...NOTHING, resend: emailOn ? "Resend" : "Renew", cancel: true };
  }
  return { roles: INVITE_ROLES, resend: emailOn ? "Resend" : null, copyLink: true, cancel: true };
}

/** The open invite an address already has, from the server's refusal. */
export function openInviteFrom(error: unknown): { inviteId: InviteRow["inviteId"] | null } | null {
  const data = (error as { data?: { code?: unknown; inviteId?: unknown } } | null)?.data;
  if (data?.code !== "ALREADY_INVITED") return null;
  return { inviteId: typeof data.inviteId === "string" ? (data.inviteId as InviteRow["inviteId"]) : null };
}
