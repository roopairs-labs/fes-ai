import { defineTable } from "convex/server";
import { v } from "convex/values";

/** The modules the server enforces today, so the ones an admin can switch. */
export const moduleNameValidator = v.union(v.literal("orders"), v.literal("requests"), v.literal("agents"));

/** Every module with a stored switch. Integrations joins moduleNameValidator
 * once its functions check the switch. */
export const moduleKeyValidator = v.union(
  v.literal("orders"),
  v.literal("requests"),
  v.literal("agents"),
  v.literal("integrations"),
);

/* Switches added after Orders and Requests, the same in workspaceModules and
   modulePreferences. Missing means the module's default, which is on, so a
   row from before the switch takes nothing away. */
export const optionalModuleFields = {
  agents: v.optional(v.boolean()),
  integrations: v.optional(v.boolean()),
};

/* What a workspace admin lets one ordinary member use, one row per member
   per workspace, keyed by the Clerk subject. A missing row means the admin
   never restricted them, so every module is on. Rows outlive removal, so a
   member who rejoins the same workspace gets their restriction back instead
   of full access. Owners and admins always have every module, whatever a
   row says.
   Separate from modulePreferences, which only changes what a member sees. */
export const workspaceModuleTables = {
  workspaceModules: defineTable({
    workspaceId: v.id("workspaces"),
    // Clerk user id (identity.subject) of the member the controls apply to.
    userId: v.string(),
    orders: v.boolean(),
    requests: v.boolean(),
    ...optionalModuleFields,
    // Clerk user id of the admin who last changed a switch.
    updatedBy: v.string(),
    updatedAt: v.number(),
  }).index("by_workspaceId_and_userId", ["workspaceId", "userId"]),
};
