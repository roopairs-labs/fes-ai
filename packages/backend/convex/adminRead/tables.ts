import { defineTable } from "convex/server";
import { v } from "convex/values";

/* The notice a workspace gets before its admins can read private chats
   (docs/fes/workspaces-sharing-onboarding.md, section 6). The audit rows
   themselves are adminReadAudit in sharing/tables.ts. Nothing writes here
   yet: admin read stays off (ADMIN_READ_SHIPPED). */
export const adminReadTables = {
  // One row per workspace: the date its notice went out.
  adminReadAnnouncements: defineTable({
    workspaceId: v.id("workspaces"),
    announcedAt: v.number(),
    announcedBy: v.string(),
  }).index("by_workspaceId", ["workspaceId"]),

  // One row per person and workspace: they saw the notice.
  adminReadNotices: defineTable({
    workspaceId: v.id("workspaces"),
    userId: v.string(),
    acknowledgedAt: v.number(),
  }).index("by_workspaceId_and_userId", ["workspaceId", "userId"]),
};
