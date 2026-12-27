import { v } from "convex/values";

import { cleanText, LIMITS } from "./access";
import { appError, existingSeatMutation, requireMember } from "./guard";
import { PERMISSIONS } from "./permissions";

/* What owners and admins can change about their own workspace. */

/**
 * Renames the caller's workspace, always the one they hold a seat in. The id
 * they send only catches a page left open since they changed workspaces.
 */
export const rename = existingSeatMutation({
  args: { expectedWorkspaceId: v.id("workspaces"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { expectedWorkspaceId, name }) => {
    const { workspaceId } = await requireMember(ctx, { minRole: PERMISSIONS.team.renameWorkspace });
    if (workspaceId !== expectedWorkspaceId) {
      throw appError("WORKSPACE_CHANGED", "Your workspace changed. Reload and try again.");
    }
    await ctx.db.patch(workspaceId, {
      name: cleanText(name, "workspace name", LIMITS.workspaceName, true)!,
    });
    return null;
  },
});
