import { v } from "convex/values";

import { hasControls } from "../aiPlans/controls";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { cleanText, LIMITS } from "./access";
import { appError, existingSeatMutation, query, requireMember } from "./guard";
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
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.renameWorkspace });
    if (member.workspaceId !== expectedWorkspaceId) {
      throw appError("WORKSPACE_CHANGED", "Your workspace changed. Reload and try again.");
    }
    const from = (await ctx.db.get(member.workspaceId))!.name;
    const to = cleanText(name, "workspace name", LIMITS.workspaceName, true)!;
    if (to === from) return null;
    await ctx.db.patch(member.workspaceId, { name: to });
    await recordWorkspaceEvent(ctx, member, { kind: "workspace_renamed", from, to });
    return null;
  },
});

/** Whether members may use AI plans and keys of their own. Null while there is
 *  no such thing to allow. */
export const ownConnections = query({
  args: {},
  handler: async (ctx): Promise<{ allowed: boolean } | null> => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.setOwnConnections });
    if (!hasControls(member.userId)) return null;
    const workspace = await ctx.db.get(member.workspaceId);
    return { allowed: workspace?.allowOwnConnections !== false };
  },
});

/** Turning it off deletes nothing: what members saved is kept and not used.
 *  Writes nothing while there is no such thing to allow. */
export const setOwnConnections = existingSeatMutation({
  args: { expectedWorkspaceId: v.id("workspaces"), allowed: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { expectedWorkspaceId, allowed }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.setOwnConnections });
    if (member.workspaceId !== expectedWorkspaceId) {
      throw appError("WORKSPACE_CHANGED", "Your workspace changed. Reload and try again.");
    }
    if (!hasControls(member.userId)) return null;
    const workspace = (await ctx.db.get(member.workspaceId))!;
    if ((workspace.allowOwnConnections !== false) === allowed) return null;
    await ctx.db.patch(member.workspaceId, { allowOwnConnections: allowed });
    await recordWorkspaceEvent(ctx, member, { kind: "own_connections_switched", on: allowed });
    return null;
  },
});
