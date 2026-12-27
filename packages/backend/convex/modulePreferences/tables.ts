import { defineTable } from "convex/server";
import { v } from "convex/values";

import { optionalModuleFields } from "../workspaceModules/tables";

/** The modules a member chose to show next to chat. All false is chat-only.
 *  A tab from before Agents or Integrations had a switch leaves it out, and
 *  saves nothing for it. */
export const modulePreferencesValidator = v.object({
  orders: v.boolean(),
  requests: v.boolean(),
  ...optionalModuleFields,
});

/* Personal navigation, one row per member per workspace. A missing row means
   the member has not chosen yet. These rows never grant or deny anything:
   access still comes from memberships alone (membership/guard.ts). */
export const modulePreferenceTables = {
  modulePreferences: defineTable({
    workspaceId: v.id("workspaces"),
    // Clerk user id (identity.subject) of the member who chose.
    userId: v.string(),
    orders: v.boolean(),
    requests: v.boolean(),
    ...optionalModuleFields,
    updatedAt: v.number(),
  }).index("by_workspaceId_and_userId", ["workspaceId", "userId"]),
};
