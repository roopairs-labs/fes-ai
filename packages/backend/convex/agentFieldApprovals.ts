import { v } from "convex/values";

import { decideApprovalInChat } from "./agentApprovals";
import { partialSchemaAccepts } from "./agentKit/partialApprovalSchema";
import { mutation } from "./membership/guard";

export const approveFields = mutation({
  args: {
    approvalId: v.id("agentApprovals"),
    decision: v.literal("approved"),
    approvedFields: v.array(v.string()),
  },
  handler: (ctx, { approvalId, decision, approvedFields }) =>
    decideApprovalInChat(ctx, approvalId, decision, { names: approvedFields, schemaAccepts: partialSchemaAccepts }),
});
