import { defineTable } from "convex/server";
import { v } from "convex/values";

import {
  accessRequestStatusValidator,
  inviteDeliveryValidator,
  inviteLinkViaValidator,
  membershipStatusValidator,
  requestableWorkspaceKindValidator,
  roleValidator,
  workspaceKindValidator,
} from "./validators";

/* Team beta membership. All four tables are new, so existing production
   rows are untouched. One workspace per Service Company; the platform
   owners (FES_OWNER_EMAILS) also hold an owner seat in "Roopairs". */
export const membershipTables = {
  workspaces: defineTable({
    name: v.string(),
    ownerUserId: v.string(),
    createdAt: v.number(),
    // "platform" marks the single workspace platform admins sit in. The
    // display name is never used to find it. Optional so a row without it
    // reads as a company workspace.
    kind: v.optional(workspaceKindValidator),
    // When the name or kind last changed. Absent until the first change.
    updatedAt: v.optional(v.number()),
    // False once members may not use AI plans and keys of their own. Absent
    // reads as allowed (aiPlans/controls.ts).
    allowOwnConnections: v.optional(v.boolean()),
  }).index("by_kind", ["kind"]),

  memberships: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.string(),
    email: v.string(),
    name: v.optional(v.string()),
    role: roleValidator,
    status: membershipStatusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_status", ["userId", "status"])
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_email", ["workspaceId", "email"])
    // Active seats of one workspace (and its owner seat) without reading
    // every row it ever had: the admin list's bounded member count.
    .index("by_workspace_status_role", ["workspaceId", "status", "role"]),

  accessRequests: defineTable({
    email: v.string(),
    name: v.string(),
    company: v.optional(v.string()),
    // Job title, not a workspace role.
    role: v.optional(v.string()),
    // What the person is setting up. Absent reads as a company.
    workspaceKind: v.optional(requestableWorkspaceKindValidator),
    note: v.optional(v.string()),
    userId: v.optional(v.string()),
    status: accessRequestStatusValidator,
    decidedBy: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_user_email", ["userId", "email"])
    .index("by_email", ["email"])
    .index("by_user", ["userId"]),

  invites: defineTable({
    workspaceId: v.id("workspaces"),
    email: v.string(),
    role: roleValidator,
    tokenHash: v.string(),
    invitedBy: v.string(),
    expiresAt: v.number(),
    acceptedAt: v.optional(v.number()),
    acceptedBy: v.optional(v.string()),
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
    // Raised by every resend. Links from an earlier round stop working.
    // Absent reads as 0, the round tokenHash belongs to.
    round: v.optional(v.number()),
    delivery: v.optional(inviteDeliveryValidator),
    // The access request this answers. If an account made it, only that account
    // may use the invite. Absent on an invite from a teammate.
    accessRequestId: v.optional(v.id("accessRequests")),
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_open_grant", ["workspaceId", "email", "acceptedAt", "revokedAt", "expiresAt"])
    .index("by_workspaceId_and_acceptedAt_and_revokedAt_and_expiresAt", [
      "workspaceId",
      "acceptedAt",
      "revokedAt",
      "expiresAt",
    ])
    .index("by_email_and_acceptedAt_and_revokedAt_and_expiresAt", [
      "email",
      "acceptedAt",
      "revokedAt",
      "expiresAt",
    ])
    .index("by_workspace", ["workspaceId"])
    .index("by_email", ["email"])
    .index("by_accessRequestId", ["accessRequestId"]),

  // Links made after the invite itself: one per email sent and one per copy
  // taken. Only hashes, like invites.tokenHash. The email rows are also the
  // record the daily limits count, so a row outlives its invite.
  inviteLinks: defineTable({
    inviteId: v.id("invites"),
    workspaceId: v.id("workspaces"),
    email: v.string(),
    tokenHash: v.string(),
    via: inviteLinkViaValidator,
    round: v.number(),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_inviteId_and_via", ["inviteId", "via"])
    .index("by_workspaceId_and_via", ["workspaceId", "via"])
    .index("by_workspaceId_and_email_and_via", ["workspaceId", "email", "via"]),

  // Mirror of Clerk users from the Svix-verified webhook (convex/clerk.ts),
  // so email checks never trust an unverifiable JWT claim.
  clerkUsers: defineTable({
    subject: v.string(),
    primaryEmail: v.optional(v.string()),
    primaryEmailVerified: v.boolean(),
    // first_name plus last_name from Clerk, for seat and request labels.
    name: v.optional(v.string()),
    deleted: v.optional(v.boolean()),
    eventAt: v.number(),
    // The Clerk event's own top-level `timestamp`. Breaks ties between two
    // events with the same `updated_at`, which Clerk doesn't bump on every
    // change.
    eventTimestamp: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_subject", ["subject"])
    .index("by_primaryEmail", ["primaryEmail"]),

  // Svix message ids already processed, so a redelivery is a no-op.
  // Pruned after 35 days by the hourly cron.
  clerkWebhookEvents: defineTable({
    svixId: v.string(),
    receivedAt: v.number(),
  })
    .index("by_svix_id", ["svixId"])
    .index("by_received_at", ["receivedAt"]),
};
