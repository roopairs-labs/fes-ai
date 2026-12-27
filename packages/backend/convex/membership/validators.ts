import { v } from "convex/values";

/* Shared validators for the team beta membership tables and API. */

export const roleValidator = v.union(
  v.literal("owner"),
  v.literal("admin"),
  v.literal("member"),
);

/** Roles a workspace admin may grant through invites or role changes. */
export const grantableRoleValidator = v.union(
  v.literal("admin"),
  v.literal("member"),
);

export const membershipStatusValidator = v.union(
  v.literal("active"),
  v.literal("removed"),
);

export const accessRequestStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("denied"),
);

export const decisionValidator = v.union(
  v.literal("approve"),
  v.literal("deny"),
);

export const placementValidator = v.union(
  v.object({ kind: v.literal("new_workspace"), name: v.string() }),
  v.object({
    kind: v.literal("existing_workspace"),
    workspaceId: v.id("workspaces"),
    role: grantableRoleValidator,
  }),
);

export const inviteStatusValidator = v.union(
  v.literal("valid"),
  v.literal("expired"),
  v.literal("used"),
  v.literal("revoked"),
);

/** Every kind a workspace can be stored as. A row without one is a company. */
export const workspaceKindValidator = v.union(
  v.literal("platform"),
  v.literal("company"),
  v.literal("brand"),
  v.literal("personal"),
);

/** The kinds a person can set up. The platform workspace is never requested. */
export const requestableWorkspaceKindValidator = v.union(
  v.literal("company"),
  v.literal("brand"),
  v.literal("personal"),
);
