import { defineTable } from "convex/server";
import { v } from "convex/values";

import {
  agentPermissionModeValidator,
  agentToolsValidator,
  agentTriggerValidator,
} from "./validators";

/* The Agents layer's tables. Starter agents are code (starters.ts), so only
   a user's own agents are rows. */
export const agentTables = {
  // A user's saved agent: the portable recipe from spec.ts, plus ownership
  // and timestamps. Capped per user in convex/agents.ts.
  agents: defineTable({
    userId: v.string(),
    version: v.number(),
    name: v.string(),
    description: v.optional(v.string()),
    instructions: v.string(),
    tools: agentToolsValidator,
    skills: v.array(v.string()),
    permissions: v.object({ mode: agentPermissionModeValidator }),
    trigger: agentTriggerValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // One integration action an agent asked to take and the user's answer.
  // The server only runs a write call when a matching row is approved and
  // unused (convex/agentApprovals.ts), so a model can never approve itself.
  agentApprovals: defineTable({
    userId: v.string(),
    threadId: v.id("threads"),
    assistantId: v.id("messages"),
    agentKey: v.string(),
    agentName: v.string(),
    integration: v.string(),
    tool: v.string(),
    // Canonical JSON of the call's arguments (agentKit/policy.ts).
    arguments: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("denied"),
      v.literal("used"),
    ),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
    usedAt: v.optional(v.number()),
  })
    .index("by_thread_and_status", ["threadId", "status"])
    .index("by_user", ["userId"]),
};
