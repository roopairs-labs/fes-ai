import { defineTable } from "convex/server";
import { v } from "convex/values";

import {
  serviceRequestCompanyValidator,
  serviceRequestStatusValidator,
  serviceRequestUrgencyValidator,
  statusHistoryEntryValidator,
} from "./validators";

/* Service requests a team member recorded for a Service Company. Scoped to
   a workspace: every member of the workspace can read them; the creator and
   admins+ can move them along (serviceRequests/requests.ts). Recording a
   request does not send it to the company. */
export const serviceRequestTables = {
  serviceRequests: defineTable({
    workspaceId: v.id("workspaces"),
    // Clerk user id (identity.subject) of the member who made it.
    createdBy: v.string(),
    threadId: v.optional(v.id("threads")),
    // One per opened form; a retried Submit finds the first row by it.
    // Rows from before the key existed have none.
    requestKey: v.optional(v.string()),
    company: serviceRequestCompanyValidator,
    equipment: v.string(),
    brand: v.optional(v.string()),
    model: v.optional(v.string()),
    problem: v.string(),
    urgency: serviceRequestUrgencyValidator,
    siteName: v.optional(v.string()),
    zip: v.string(),
    contactName: v.string(),
    contactPhone: v.string(),
    status: serviceRequestStatusValidator,
    statusHistory: v.array(statusHistoryEntryValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_workspace_updated", ["workspaceId", "updatedAt"])
    .index("by_workspace_status_updated", ["workspaceId", "status", "updatedAt"])
    .index("by_creator", ["createdBy"])
    .index("by_workspace_creator_key", ["workspaceId", "createdBy", "requestKey"]),
};
