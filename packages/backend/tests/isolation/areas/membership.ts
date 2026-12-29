import { api, internal } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";
import { hashInviteToken } from "../../../convex/membership/invites";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const CONSOLE = "Platform admins decide who gets into the beta, for every company.";
const SCHEDULED = "Internal. invites.ts schedules it for an invite it just checked, and the create and resend cases run it.";
const DAY = 24 * 60 * 60 * 1000;

/** Seats, invites and access requests. */
export const membership = defineArea({
  files: [
    "membership/access", "membership/admin", "membership/approvals", "membership/guard", "membership/inviteEmail", "membership/invites",
    "membership/members", "membership/workspaceSettings", "membership/accountEvents",
  ],

  async seed(ctx, { company, tag, workspaceId, member, me }) {
    const add = async (link: string, fields: Partial<Doc<"invites">> = {}) =>
      ctx.db.insert("invites", {
        workspaceId, email: member.email, role: "member", tokenHash: await hashInviteToken(`${link}-to-${tag}`),
        invitedBy: me.userId, expiresAt: NOW + 7 * DAY, createdAt: NOW, ...fields,
      });
    const invite = await add("invite");
    const ownerInvite = await add("owner-invite", { role: "owner" });
    const usedInvite = await add("used-invite", { acceptedAt: NOW, acceptedBy: member.userId });
    const waitingEmail = `invited@${tag}.test`;
    const waitingInvite = await add("waiting-invite", { email: waitingEmail });
    await ctx.db.insert("inviteLinks", {
      inviteId: waitingInvite, workspaceId, email: waitingEmail, tokenHash: `copied-link-to-${tag}`, via: "copy", round: 0,
    });
    const accessRequest = await ctx.db.insert("accessRequests", {
      email: `newcomer@${tag}.test`, name: `${tag} newcomer`, company, note: "We run six kitchens.",
      status: "pending", createdAt: NOW,
    });
    // For listWithoutOwnerPage: the only owner deleted their account, and a member is left.
    const ownerless = await ctx.db.insert("workspaces", {
      name: `${company} Night Shift`, ownerUserId: `former-owner-of-${tag}`, createdAt: NOW, kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId: ownerless, userId: `night-cook-at-${tag}`, email: `night-cook@${tag}.test`, role: "member",
      status: "active", createdAt: NOW, updatedAt: NOW,
    });
    const approvedEmail = `approved@${tag}.test`;
    const approvedRequest = await ctx.db.insert("accessRequests", {
      email: approvedEmail, name: `${tag} approved`, company, status: "invited", createdAt: NOW, decidedAt: NOW,
    });
    await add("approval", { email: approvedEmail, accessRequestId: approvedRequest });
    return { invite, ownerInvite, usedInvite, waitingEmail, waitingInvite, accessRequest, approvedRequest };
  },

  cases: (on) => [
    on.query(api.membership.access.me, () => ({})),
    on.query(internal.membership.guard.resolveForAction, () => ({})),
    on.mutation(internal.membership.guard.bootstrapSelfForAction, () => ({})),
    on.query(api.membership.access.listRequests, () => ({}), { as: "platformAdmin", platformAdminMay: CONSOLE }),
    on.query(
      api.membership.access.listRequests,
      () => ({ status: "pending" }),
      { when: "by status", as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.mutation(
      api.membership.access.decideRequest,
      (side) => ({
        requestId: side.accessRequest,
        decision: "approve",
        placement: { kind: "existing_workspace", workspaceId: side.workspaceId, role: "admin" },
      }),
      { as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.mutation(
      api.membership.access.decideRequest,
      (side) => ({ requestId: side.accessRequest, decision: "approve" }),
      { when: "into a new workspace", as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.query(api.membership.approvals.list, () => ({}), { as: "platformAdmin", platformAdminMay: CONSOLE }),
    on.mutation(
      api.membership.approvals.resend,
      (side) => ({ requestId: side.approvedRequest }),
      { as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.mutation(
      api.membership.approvals.copyLink,
      (side) => ({ requestId: side.approvedRequest }),
      { as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.mutation(
      api.membership.approvals.cancel,
      (side) => ({ requestId: side.approvedRequest }),
      { as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.query(api.membership.admin.listWorkspaces, () => ({}), { as: "platformAdmin", platformAdminMay: CONSOLE }),
    on.query(
      api.membership.admin.listWorkspacesPage,
      () => ({ paginationOpts: { numItems: 10, cursor: null } }),
      { as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.query(
      api.membership.admin.listWithoutOwnerPage,
      () => ({ paginationOpts: { numItems: 10, cursor: null } }),
      { as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.mutation(api.membership.workspaceSettings.rename, (side) => ({
      expectedWorkspaceId: side.workspaceId, name: "Night Shift Refrigeration",
    })),
    on.query(api.membership.workspaceSettings.ownConnections, () => ({}), {
      acmeGets: (answer) => (answer as { allowed: boolean } | null)?.allowed === true,
    }),
    on.mutation(api.membership.workspaceSettings.setOwnConnections, (side) => ({
      expectedWorkspaceId: side.workspaceId, allowed: false,
    })),
    on.query(api.membership.members.list, () => ({})),
    on.mutation(api.membership.members.setRole, (side) => ({ membershipId: side.memberSeat, role: "admin" })),
    on.mutation(
      api.membership.members.setRole,
      (side) => ({ membershipId: side.ownerSeat, role: "member" }),
      { when: "the last owner", acmeIsRefused: "LAST_OWNER" },
    ),
    on.mutation(api.membership.members.remove, (side) => ({ membershipId: side.memberSeat })),
    on.query(api.membership.invites.list, () => ({})),
    on.mutation(api.membership.invites.create, (side) => ({ email: `new-hire@${side.tag}.test`, role: "owner" })),
    on.mutation(
      api.membership.invites.create,
      (side) => ({ email: side.member.email, role: "owner" }),
      { when: "for someone already in", acmeIsRefused: "ALREADY_A_MEMBER" },
    ),
    on.mutation(
      api.membership.invites.create,
      (side) => ({ email: side.waitingEmail, role: "owner" }),
      { when: "for someone already invited", acmeIsRefused: "ALREADY_INVITED" },
    ),
    on.mutation(api.membership.invites.resend, (side) => ({ inviteId: side.waitingInvite })),
    on.mutation(api.membership.invites.setRole, (side) => ({ inviteId: side.waitingInvite, role: "admin" })),
    on.mutation(api.membership.invites.copyLink, (side) => ({ inviteId: side.waitingInvite })),
    on.mutation(api.membership.invites.revoke, (side) => ({ inviteId: side.invite })),
    on.mutation(api.membership.invites.revoke, (side) => ({ inviteId: side.ownerInvite }), { when: "for an owner" }),
    on.mutation(
      api.membership.invites.revoke,
      (side) => ({ inviteId: side.usedInvite }),
      { when: "already used", acmeGets: (answer) => answer === null },
    ),
  ],

  exempt: {
    "membership/inviteEmail:send": SCHEDULED,
    "membership/inviteEmail:begin": SCHEDULED,
    "membership/inviteEmail:finish": SCHEDULED,
    "membership/inviteEmail:giveUp": SCHEDULED,
    "membership/members:bootstrapOwner": "Internal. It seats people on the platform admin list, in the platform workspace only.",
    "membership/accountEvents:appointOwner": "Internal. An operator runs it by hand, and it refuses while the workspace has an owner.",
    "membership/access:requestAccess": "Names no workspace. It files a request under the caller's own verified email.",
    "membership/access:askAgain": "Names no workspace. It reopens the caller's own request.",
    "membership/invites:preview": "Made for people outside the workspace: whoever holds the link sees what it is for.",
    "membership/invites:accept": "Made for people outside the workspace. inviteLinks.test.ts shows it never moves anyone between two.",
  },
});
