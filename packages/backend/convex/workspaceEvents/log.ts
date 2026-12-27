import { paginationOptsValidator } from "convex/server";

import { query } from "../_generated/server";
import { requireMember } from "../membership/guard";
import { PERMISSIONS } from "../membership/permissions";

/** The most changes one page starts with, whatever the app asks for. */
export const LOG_PAGE_MAX = 100;

/** The audit log of the caller's own workspace, newest first. Names are the
 *  ones people had at the time. No `by` means FES AI made the change itself. */
export const list = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const { workspaceId } = await requireMember(ctx, { minRole: PERMISSIONS.team.viewAuditLog });
    const result = await ctx.db
      .query("workspaceEvents")
      .withIndex("by_workspaceId_and_at", (q) => q.eq("workspaceId", workspaceId))
      .order("desc")
      .paginate({
        ...paginationOpts,
        numItems: Math.max(1, Math.min(paginationOpts.numItems, LOG_PAGE_MAX)),
      });
    return {
      ...result,
      page: result.page.map(({ _id, at, actorUserId, actorName, event }) => ({
        id: _id,
        at,
        by: actorUserId === undefined ? null : { userId: actorUserId, name: actorName ?? null },
        event,
      })),
    };
  },
});
