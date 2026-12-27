import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalAction, internalMutation } from "../_generated/server";
import { sendEmail } from "../email";
import {
  workspaceInviteHtml,
  workspaceInviteSubject,
  workspaceInviteText,
} from "../emails/workspaceInvite";
import { siteUrl } from "../site";
import { displayEmailFor } from "./guard";
import {
  currentStatus,
  emailsSpent,
  hashInviteToken,
  INVITE_TTL_DAYS,
  inviterOf,
  inviteStatus,
  inviteUrlFor,
  newInviteToken,
  roundOf,
} from "./invites";

/* Sends one invite email. The token is made here, inside the action, and
   goes nowhere but into the email: the database keeps its hash, and no
   function returns it. That is what lets the emailed link prove the reader
   owns the address, which a link the inviter copied can't. */

const attempt = { inviteId: v.id("invites"), round: v.number() };

/** Internal: scheduled by invites.ts. Never retried, so nobody gets two. */
export const send = internalAction({
  args: attempt,
  returns: v.null(),
  handler: async (ctx, { inviteId, round }): Promise<null> => {
    const token = newInviteToken();
    const details = await ctx.runMutation(internal.membership.inviteEmail.begin, {
      inviteId,
      round,
      tokenHash: await hashInviteToken(token),
    });
    if (!details) return null;
    const email = {
      ...details,
      url: inviteUrlFor(token),
      expiresInDays: INVITE_TTL_DAYS,
      logoUrl: `${siteUrl()}/fes-ai-mark.png`,
    };
    // No reply-to: a reply quotes the link, and the inviter must never hold it.
    const result = await sendEmail({
      to: email.to,
      subject: workspaceInviteSubject(email),
      html: workspaceInviteHtml(email),
      text: workspaceInviteText(email),
    });
    if (!result.ok) {
      // The answer may quote our request, link included. Nothing as long as a
      // token is logged.
      const error = result.error.replace(/[\w-]{20,}/g, "…");
      console.error("Invite email failed", { inviteId, error });
      if (result.maybeSent) {
        await ctx.runMutation(internal.membership.inviteEmail.giveUp, { inviteId, round });
        return null;
      }
    }
    await ctx.runMutation(internal.membership.inviteEmail.finish, {
      inviteId,
      round,
      sent: result.ok,
    });
    return null;
  },
});

/** Internal: checks the invite again, records the link and hands over what
 *  the email says. Null means there is nothing to send. */
export const begin = internalMutation({
  args: { ...attempt, tokenHash: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      to: v.string(),
      workspaceName: v.string(),
      inviterName: v.union(v.string(), v.null()),
      inviterEmail: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, { inviteId, round, tokenHash }) => {
    const invite = await ctx.db.get(inviteId);
    // Cancelled, used or sent again since this was scheduled.
    if (!invite || roundOf(invite) !== round || inviteStatus(invite) !== "valid") return null;
    const workspace = await ctx.db.get(invite.workspaceId);
    if (!workspace) return null;

    const senderMay = (await currentStatus(ctx, invite)) === "valid";
    if (!senderMay || (await emailsSpent(ctx, invite))) {
      const reason = senderMay ? ("daily_limit" as const) : ("sender_lost_access" as const);
      await ctx.db.patch(inviteId, { delivery: { state: "failed", at: Date.now(), reason } });
      return null;
    }
    await ctx.db.insert("inviteLinks", {
      inviteId,
      workspaceId: invite.workspaceId,
      email: invite.email,
      tokenHash,
      via: "email",
      round,
    });
    // A platform admin who approved a request has no seat here, so their
    // address stays out of the email.
    const { teammate, name } = await inviterOf(ctx, invite);
    return {
      to: invite.email,
      workspaceName: workspace.name,
      inviterName: name,
      inviterEmail: teammate
        ? await displayEmailFor(ctx, invite.invitedBy, teammate.email)
        : null,
    };
  },
});

/** Internal: what the email service answered. */
export const finish = internalMutation({
  args: { ...attempt, sent: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { inviteId, round, sent }) => {
    const invite = await ctx.db.get(inviteId);
    if (!invite || roundOf(invite) !== round) return null;
    const at = Date.now();
    await ctx.db.patch(inviteId, {
      delivery: sent ? { state: "sent", at } : { state: "failed", at, reason: "refused" },
    });
    return null;
  },
});

/** Internal: an email with no answer, after two minutes or a broken
 *  connection, stops saying "sending". */
export const giveUp = internalMutation({
  args: attempt,
  returns: v.null(),
  handler: async (ctx, { inviteId, round }) => {
    const invite = await ctx.db.get(inviteId);
    if (!invite || roundOf(invite) !== round || invite.delivery?.state !== "sending") return null;
    await ctx.db.patch(inviteId, {
      delivery: { state: "failed", at: Date.now(), reason: "unconfirmed" },
    });
    return null;
  },
});
