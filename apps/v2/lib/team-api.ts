import { makeFunctionReference } from "convex/server";

import type { AccessMe, InvitePreview, TeamRole } from "./team-access";

/* The team beta's Convex functions (packages/backend/convex/membership/*),
   named once here and typed to the agreed contract. Built with
   makeFunctionReference so the UI compiles and degrades cleanly while the
   membership modules land; switch these to `api.membership.*` in this one
   file once they are in _generated/api.d.ts. */

type Grantable = Exclude<TeamRole, "owner">;

export type AccessRequestRow = {
  _id: string;
  email: string;
  name: string;
  company?: string;
  role?: string;
  note?: string;
  status: "pending" | "approved" | "denied";
  createdAt: number;
};

export type Placement =
  | { kind: "new_workspace"; name: string }
  | { kind: "existing_workspace"; workspaceId: string; role: Grantable };

export type WorkspaceOption = { _id: string; name: string; memberCount?: number };

export type MemberListRow = {
  _id?: string;
  membershipId?: string;
  userId: string;
  email: string;
  name?: string | null;
  role: TeamRole;
};

export type InviteRow = {
  _id: string;
  email: string;
  role: TeamRole;
  status: string;
  expiresAt: number;
  createdAt: number;
};

const q = <Args extends Record<string, unknown>, Out>(name: string) =>
  makeFunctionReference<"query", Args, Out>(name);
const m = <Args extends Record<string, unknown>, Out>(name: string) =>
  makeFunctionReference<"mutation", Args, Out>(name);

export const teamApi = {
  me: q<Record<string, never>, AccessMe>("membership/access:me"),
  requestAccess: m<{ name: string; company?: string; role?: string; note?: string }, unknown>(
    "membership/access:requestAccess",
  ),
  listRequests: q<{ status?: AccessRequestRow["status"] }, AccessRequestRow[]>("membership/access:listRequests"),
  decideRequest: m<{ requestId: string; decision: "approve" | "deny"; placement?: Placement }, unknown>(
    "membership/access:decideRequest",
  ),
  listWorkspaces: q<Record<string, never>, WorkspaceOption[]>("membership/admin:listWorkspaces"),
  createInvite: m<{ email: string; role: Grantable }, { inviteUrl: string }>("membership/invites:create"),
  listInvites: q<Record<string, never>, InviteRow[]>("membership/invites:list"),
  revokeInvite: m<{ inviteId: string }, unknown>("membership/invites:revoke"),
  previewInvite: q<{ token: string }, InvitePreview | null>("membership/invites:preview"),
  acceptInvite: m<{ token: string }, unknown>("membership/invites:accept"),
  listMembers: q<Record<string, never>, MemberListRow[]>("membership/members:list"),
  setRole: m<{ membershipId: string; role: TeamRole }, unknown>("membership/members:setRole"),
  removeMember: m<{ membershipId: string }, unknown>("membership/members:remove"),
};
