import { defineTable } from "convex/server";
import { v } from "convex/values";

import { workspaceEventValidator } from "./validators";

/* The audit log: who changed what in a workspace. One row per change, written
   by recordWorkspaceEvent (record.ts) in the same mutation as the change and
   never edited. Admin reads of private chats are adminReadAudit instead,
   because those rows also grant the read. */
export const workspaceEventTables = {
  workspaceEvents: defineTable({
    workspaceId: v.id("workspaces"),
    at: v.number(),
    // Absent when FES AI made the change itself, such as ending the seat of a
    // deleted account.
    actorUserId: v.optional(v.string()),
    actorName: v.optional(v.string()),
    event: workspaceEventValidator,
  }).index("by_workspaceId_and_at", ["workspaceId", "at"]),
};
