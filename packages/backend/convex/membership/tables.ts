import { defineTable } from "convex/server";
import { v } from "convex/values";

import {
  accessRequestStatusValidator,
  membershipStatusValidator,
  roleValidator,
} from "./validators";

/* Team beta membership. All four tables are new, so existing production
   rows are untouched. One workspace per Service Company; the platform
   owners (FES_OWNER_EMAILS) also hold an owner seat in "Roopairs". */
export const membershipTables = {
  workspaces: defineTable({
    name: v.string(),
    ownerUserId: v.string(),
    createdAt: v.number(),
  }).index("by_name", ["name"]),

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
    .index("by_workspace", ["workspaceId"])
    .index("by_workspace_email", ["workspaceId", "email"]),

  accessRequests: defineTable({
    email: v.string(),
    name: v.string(),
    company: v.optional(v.string()),
    // Job title, not a workspace role.
    role: v.optional(v.string()),
    note: v.optional(v.string()),
    userId: v.optional(v.string()),
    status: accessRequestStatusValidator,
    decidedBy: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_status", ["status"])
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
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_workspace", ["workspaceId"])
    .index("by_email", ["email"]),
};
