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

export const wordingValidator = v.union(
  v.literal("reads"),
  v.literal("ours"),
  v.literal("named"),
  v.literal("outside"),
);

export const appSaysValidator = v.object({
  title: v.optional(v.string()),
  description: v.optional(v.string()),
});

export const partialApprovalCardValidator = v.object({
  changes: v.string(),
  fields: v.array(v.string()),
  approved: v.optional(v.array(v.string())),
  confirmed: v.optional(v.array(v.string())),
});

/** The approval card's record on an assistant message. */
export const approvalPhaseFields = {
  kind: v.literal("approval"),
  approvalId: v.optional(v.string()),
  agentName: v.optional(v.string()),
  server: v.optional(v.string()),
  tool: v.optional(v.string()),
  arguments: v.optional(v.string()),
  currentValues: v.optional(v.string()),
  partialApproval: v.optional(partialApprovalCardValidator),
  // What the call would do, in plain words ("Send email with Gmail"), one
  // line per action; a Composio batch lists each inner action.
  actions: v.optional(v.array(v.string())),
  // Where each of those lines comes from (plainWords.ts Wording). Absent on
  // cards from before Dec 27, 2026.
  wording: v.optional(v.array(wordingValidator)),
  // The app's own title and description of the tool. Anyone can run a server,
  // so the card shows them as the app's words, next to the tool's name.
  appSays: v.optional(appSaysValidator),
  // Whose account it runs on ("sam@example.com"), or the address of a server
  // the user added, when it's known.
  account: v.optional(v.string()),
  decision: v.optional(
    v.union(v.literal("approved"), v.literal("denied")),
  ),
  // What became of it after the decision: the approved call ran (executed
  // or failed), or the request was voided (cancelled: its agent, server or
  // chat changed, or access ended before it was sent; expired: it sat too
  // long). unknown: it was sent, and access ended before its answer came
  // back. Absent while still open.
  outcome: v.optional(
    v.union(
      v.literal("executed"),
      v.literal("failed"),
      v.literal("cancelled"),
      v.literal("expired"),
      v.literal("unknown"),
    ),
  ),
  // The app itself answered the approved call with an error.
  answeredError: v.optional(v.boolean()),
  // For the user: why the action didn't run or may not have, and what to do.
  reason: v.optional(v.string()),
  // The user already approved this same action in this chat, and it may have
  // run: the card says so before they approve it again.
  repeat: v.optional(v.boolean()),
  // When an approval stops being usable, so a later turn's history can say
  // it lapsed instead of asking for it to be run.
  expiresAt: v.optional(v.number()),
  contentOffset: v.optional(v.number()),
  pending: v.optional(v.boolean()),
};
