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
  // A row is bound to the full arguments (argsHash), the resolved server row
  // and its config revision, and the agent and its revision; any change voids
  // it. Fields added after launch are optional so older rows stay valid;
  // those rows simply never match again.
  agentApprovals: defineTable({
    userId: v.string(),
    threadId: v.id("threads"),
    assistantId: v.id("messages"),
    agentKey: v.string(),
    agentRevision: v.optional(v.string()),
    agentName: v.string(),
    // The server's display name when asked, for the card only.
    integration: v.string(),
    serverId: v.optional(v.id("mcpServers")),
    serverRevision: v.optional(v.string()),
    tool: v.string(),
    // Canonical JSON of the call's full arguments (agentKit/policy.ts),
    // capped by refusing longer calls, never by truncating.
    arguments: v.string(),
    currentValues: v.optional(v.string()),
    readRecordKey: v.optional(v.string()),
    readRecordAt: v.optional(v.number()),
    readRecordValues: v.optional(v.string()),
    readWorkspaceId: v.optional(v.id("workspaces")),
    partialApproval: v.optional(v.object({
      changes: v.string(),
      metaKey: v.optional(v.string()),
      listMode: v.optional(v.literal("positional-patch")),
      scopeKey: v.optional(v.string()),
      fields: v.array(v.string()),
      inputSchema: v.string(),
      selection: v.optional(v.object({
        fields: v.array(v.string()),
        arguments: v.string(),
      })),
    })),
    // SHA-256 of `arguments`, the matching key.
    argsHash: v.optional(v.string()),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("denied"),
      v.literal("used"),
      // Voided: its agent, server or chat changed, or it expired.
      v.literal("revoked"),
    ),
    // "queued" while an approved call waits for its continuation turn,
    // which starts once the thread's current reply settles.
    continuation: v.optional(v.literal("queued")),
    // The stream of the continuation turn this approval started. Only that
    // stream may use it: a retry or edit mints a new stream and gets a
    // fresh card instead.
    continuationStreamId: v.optional(v.string()),
    // Set when the chat's agent changed while this approval was consumed
    // but its call not yet settled. The last check before sending refuses
    // it, even if the chat has since switched back.
    bindingVoidedAt: v.optional(v.number()),
    // The approver's display name, for the continuation's prompt.
    userName: v.optional(v.string()),
    // The caller's retry key (stream + tool call), so a retried request
    // returns the same row instead of adding a second card.
    idempotencyKey: v.optional(v.string()),
    // How the approved call went once it ran. "unknown": it was sent, and
    // access ended before its answer came back.
    outcome: v.optional(
      v.union(v.literal("executed"), v.literal("failed"), v.literal("unknown")),
    ),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
    usedAt: v.optional(v.number()),
  })
    .index("by_thread_and_status", ["threadId", "status"])
    .index("by_thread_server_revision_read_key_at", ["threadId", "serverId", "serverRevision", "readRecordKey", "readRecordAt"])
    .index("by_thread_hash_status", [
      "threadId",
      "argsHash",
      "status",
      "decidedAt",
    ])
    .index("by_thread_continuation", ["threadId", "continuation"])
    .index("by_idempotency_key", ["idempotencyKey"])
    .index("by_created_at", ["createdAt"])
    .index("by_user", ["userId"]),
};
