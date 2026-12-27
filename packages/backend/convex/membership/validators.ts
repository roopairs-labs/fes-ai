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
  // Approved, with an invite they haven't used yet. Nothing writes it so far.
  v.literal("invited"),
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

/** What one link is worth. "replaced": a newer invite for the address is open. */
export const linkStatusValidator = v.union(inviteStatusValidator, v.literal("replaced"));

/** Which way an invite link travels. An "email" link goes only to the invited
 *  address, so opening it proves the person reads that inbox. A "copy" link is
 *  handed to the inviter and proves nothing. */
export const inviteLinkViaValidator = v.union(v.literal("email"), v.literal("copy"));

/** Why an invite email did not go out. */
export const inviteEmailFailureValidator = v.union(
  // The email service said no.
  v.literal("refused"),
  // No answer in time, so it may or may not have gone out.
  v.literal("unconfirmed"),
  v.literal("daily_limit"),
  // The person who sent it can no longer invite people here.
  v.literal("sender_lost_access"),
);

/** The latest invite email. A row without one was never emailed. */
export const inviteDeliveryValidator = v.union(
  v.object({ state: v.literal("sending") }),
  v.object({ state: v.literal("sent"), at: v.number() }),
  v.object({ state: v.literal("failed"), at: v.number(), reason: inviteEmailFailureValidator }),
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
