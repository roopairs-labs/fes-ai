import { v } from "convex/values";

/* Convex validators for the agent recipe (see spec.ts for the shape and the
   reasoning). Kept apart from spec.ts so the browser can import the plain
   spec without pulling in convex/values. */

export const builtinToolGrantValidator = v.union(
  v.literal("fes_directory"),
  v.literal("manufacturer_locator"),
  v.literal("web_search"),
  v.literal("documents"),
);

export const agentPermissionModeValidator = v.union(
  v.literal("read_only"),
  v.literal("ask_before_actions"),
);

/* "text_message" is accepted by the shape so saved data can carry it later;
   normalizeAgentSpec rejects it until that trigger ships. */
export const agentTriggerValidator = v.object({
  kind: v.union(v.literal("chat"), v.literal("text_message")),
});

export const agentToolsValidator = v.object({
  builtin: v.array(builtinToolGrantValidator),
  integrations: v.array(v.string()),
});

/** The editable fields, as the create and update mutations take them. */
export const agentInputFields = {
  name: v.string(),
  description: v.optional(v.string()),
  instructions: v.string(),
  tools: agentToolsValidator,
  skills: v.array(v.string()),
  permissions: v.object({ mode: agentPermissionModeValidator }),
  trigger: agentTriggerValidator,
};

/** The approval card's record on an assistant message. */
export const approvalPhaseFields = {
  kind: v.literal("approval"),
  approvalId: v.optional(v.string()),
  agentName: v.optional(v.string()),
  server: v.optional(v.string()),
  tool: v.optional(v.string()),
  arguments: v.optional(v.string()),
  decision: v.optional(
    v.union(v.literal("approved"), v.literal("denied")),
  ),
  contentOffset: v.optional(v.number()),
  pending: v.optional(v.boolean()),
};
