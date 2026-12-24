import { defineTable } from "convex/server";
import { v } from "convex/values";

import { adminReadActionValidator } from "./validators";

/* Chat sharing tables. New tables only, so existing rows are untouched.
   See docs/fes/workspaces-sharing-onboarding.md. */
export const sharingTables = {
  /* One row each time a workspace admin opens a chat through the audited,
     read-only admin path. Queries cannot write, so the open mutation writes
     this row first and the read query requires a live one (expiresAt) for
     the same admin and thread. Nothing writes here yet: admin read stays
     disabled until the announcement ships (ADMIN_READ_SHIPPED). */
  adminReadAudit: defineTable({
    workspaceId: v.id("workspaces"),
    threadId: v.id("threads"),
    adminUserId: v.string(),
    action: adminReadActionValidator,
    at: v.number(),
    expiresAt: v.number(),
    reason: v.optional(v.string()),
  })
    .index("by_workspace_at", ["workspaceId", "at"])
    .index("by_thread_at", ["threadId", "at"])
    .index("by_admin_thread", ["adminUserId", "threadId", "expiresAt"]),
};
