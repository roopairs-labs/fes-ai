import { api } from "@whirl/backend/convex/_generated/api";
import type { FunctionArgs, FunctionReturnType } from "convex/server";

/* The team beta's Convex functions (packages/backend/convex/membership/*),
   named once here so the UI reads one place. Row types come straight from
   the backend's return types. */

export const teamApi = {
  me: api.membership.access.me,
  requestAccess: api.membership.access.requestAccess,
  askAgain: api.membership.access.askAgain,
  listRequests: api.membership.access.listRequests,
  decideRequest: api.membership.access.decideRequest,
  listApproved: api.membership.approvals.list,
  resendApproval: api.membership.approvals.resend,
  copyApprovalLink: api.membership.approvals.copyLink,
  cancelApproval: api.membership.approvals.cancel,
  listWorkspacesPage: api.membership.admin.listWorkspacesPage,
  listWithoutOwnerPage: api.membership.admin.listWithoutOwnerPage,
  createInvite: api.membership.invites.create,
  listInvites: api.membership.invites.list,
  resendInvite: api.membership.invites.resend,
  setInviteRole: api.membership.invites.setRole,
  copyInviteLink: api.membership.invites.copyLink,
  revokeInvite: api.membership.invites.revoke,
  previewInvite: api.membership.invites.preview,
  acceptInvite: api.membership.invites.accept,
  listMembers: api.membership.members.list,
  setRole: api.membership.members.setRole,
  removeMember: api.membership.members.remove,
};

export type AccessRequestRow = FunctionReturnType<typeof api.membership.access.listRequests>[number];
export type WorkspaceOption = FunctionReturnType<typeof api.membership.admin.listWorkspacesPage>["page"][number];
export type WorkspaceWithoutOwner = FunctionReturnType<typeof api.membership.admin.listWithoutOwnerPage>["page"][number];
export type InviteRow = FunctionReturnType<typeof api.membership.invites.list>[number];
export type ApprovedRow = FunctionReturnType<typeof api.membership.approvals.list>[number];
export type MemberListRow = FunctionReturnType<typeof api.membership.members.list>[number];
export type Placement = NonNullable<FunctionArgs<typeof api.membership.access.decideRequest>["placement"]>;
