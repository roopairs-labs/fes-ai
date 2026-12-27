import { defineTable } from "convex/server";
import { v } from "convex/values";

import { adminReadActionValidator } from "./validators";

/* Chat sharing tables. New tables only, so existing rows are untouched.
   See docs/fes/workspaces-sharing-onboarding.md. */
export const sharingTables = {
  /* Per-person download counter for /sharing/attachment, one row per
     minute window; sharing/viewer.ts prunes old windows as it goes. */
  sharingDownloadWindows: defineTable({
    userId: v.string(),
    windowStart: v.number(),
    count: v.number(),
  }).index("by_user_window", ["userId", "windowStart"]),

  /* Teams inside a workspace. Admins create them; a Team-audience chat is
     readable by the team's active members. Read through sharing/teams.ts
     (teamIdsFor, isTeamMember), which the module entitlement work also
     calls. */
  teams: defineTable({
    workspaceId: v.id("workspaces"),
    name: v.string(),
    createdBy: v.string(),
    createdAt: v.number(),
    archivedAt: v.optional(v.number()),
  }).index("by_workspace", ["workspaceId"]),

  /* One row per (team, user), ever. Removing sets active false and
     removedAt; adding again reactivates the same row (sharing/teams.ts
     addTeamMember), so removed history can never crowd out an active team
     or produce a duplicate. Reads use the active indexes only. */
  teamMembers: defineTable({
    teamId: v.id("teams"),
    // Copied from the team so "my teams in this workspace" is one index read.
    workspaceId: v.id("workspaces"),
    userId: v.string(),
    active: v.boolean(),
    addedBy: v.string(),
    addedAt: v.number(),
    removedAt: v.optional(v.number()),
    removedBy: v.optional(v.string()),
  })
    .index("by_team_user", ["teamId", "userId"])
    .index("by_workspace_user_active", ["workspaceId", "userId", "active"])
    .index("by_team_active", ["teamId", "active"]),

  /* The people a Selected-audience chat is shared with. One row per (chat,
     person), ever: removing sets active false and removedAt, adding again
     reactivates the row, like teamMembers. Only members of the chat's
     workspace; people outside it are threadGuests. Nothing writes here yet. */
  threadParticipants: defineTable({
    threadId: v.id("threads"),
    // Copied from the chat, so "Shared with me" and the cleanup when a seat
    // ends are each one index read.
    workspaceId: v.id("workspaces"),
    userId: v.string(),
    active: v.boolean(),
    addedBy: v.string(),
    addedAt: v.number(),
    removedAt: v.optional(v.number()),
    removedBy: v.optional(v.string()),
  })
    .index("by_threadId_and_userId", ["threadId", "userId"])
    .index("by_threadId_and_active", ["threadId", "active"])
    .index("by_userId_and_workspaceId_and_active_and_addedAt", [
      "userId",
      "workspaceId",
      "active",
      "addedAt",
    ]),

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
