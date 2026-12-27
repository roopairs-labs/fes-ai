import { api } from "../../../convex/_generated/api";
import { hashInviteToken } from "../../../convex/membership/invites";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const CONSOLE = "Platform admins decide who gets into the beta, for every company.";
const DAY = 24 * 60 * 60 * 1000;

/** Seats, invites and access requests. */
export const membership = defineArea({
  files: ["membership/access", "membership/admin", "membership/invites", "membership/members"],

  async seed(ctx, { company, tag, workspaceId, member, me }) {
    const invite = await ctx.db.insert("invites", {
      workspaceId, email: member.email, role: "member", tokenHash: await hashInviteToken(`invite-link-to-${tag}`),
      invitedBy: me.userId, expiresAt: NOW + 7 * DAY, createdAt: NOW,
    });
    const accessRequest = await ctx.db.insert("accessRequests", {
      email: `newcomer@${tag}.test`, name: `${tag} newcomer`, company, note: "We run six kitchens.",
      status: "pending", createdAt: NOW,
    });
    return { invite, accessRequest };
  },

  cases: (on) => [
    on.query(api.membership.access.me, () => ({})),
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
    on.query(api.membership.admin.listWorkspaces, () => ({}), { as: "platformAdmin", platformAdminMay: CONSOLE }),
    on.query(
      api.membership.admin.listWorkspacesPage,
      () => ({ paginationOpts: { numItems: 10, cursor: null } }),
      { as: "platformAdmin", platformAdminMay: CONSOLE },
    ),
    on.query(api.membership.members.list, () => ({})),
    on.mutation(api.membership.members.setRole, (side) => ({ membershipId: side.memberSeat, role: "admin" })),
    on.mutation(api.membership.members.remove, (side) => ({ membershipId: side.memberSeat })),
    on.query(api.membership.invites.list, () => ({})),
    on.mutation(api.membership.invites.create, (side) => ({ email: side.member.email, role: "owner" })),
    on.mutation(api.membership.invites.revoke, (side) => ({ inviteId: side.invite })),
  ],

  exempt: {
    "membership/access:requestAccess": "Names no workspace. It files a request under the caller's own verified email.",
    "membership/invites:preview": "Made for people outside the workspace: whoever holds the link sees what it is for.",
    "membership/invites:accept": "Made for people outside the workspace. inviteLinks.test.ts shows it never moves anyone between two.",
  },
});
