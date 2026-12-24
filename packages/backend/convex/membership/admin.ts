import { paginationOptsValidator } from "convex/server";

import { query } from "../_generated/server";
import { requirePlatformAdmin } from "./guard";

/* Platform admin tools across every Service Company workspace. */

/** Most workspaces one page returns, whatever the client asks for. */
export const ADMIN_WORKSPACE_PAGE_MAX = 50;

/**
 * Active seats counted per workspace before the count reads as "N+".
 *
 * Cheap and bounded on purpose: one page is at most ADMIN_WORKSPACE_PAGE_MAX
 * workspaces x (MEMBER_COUNT_CAP + 1) seat rows, about 10,000 documents,
 * well inside the 32,000-document scan limit. When exact counts at any size
 * matter, replace this with the Convex Aggregate component
 * (@convex-dev/aggregate) namespaced by workspaceId and kept in step in
 * activateSeat (guard.ts) and seat removal (members.ts); see R2 in
 * docs/fes/convex-standard.md.
 */
export const MEMBER_COUNT_CAP = 200;

/**
 * Every workspace, newest first, one page at a time (`usePaginatedQuery`
 * with a "Load more" control on the Team screen).
 */
export const listWorkspaces = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    await requirePlatformAdmin(ctx);
    const result = await ctx.db
      .query("workspaces")
      .order("desc")
      .paginate({
        ...paginationOpts,
        numItems: Math.max(1, Math.min(paginationOpts.numItems, ADMIN_WORKSPACE_PAGE_MAX)),
      });
    const page = await Promise.all(
      result.page.map(async (workspace) => {
        const active = await ctx.db
          .query("memberships")
          .withIndex("by_workspace_status_role", (q) =>
            q.eq("workspaceId", workspace._id).eq("status", "active"),
          )
          .take(MEMBER_COUNT_CAP + 1);
        // The named owner's seat comes off their own (short) membership list,
        // so it is found even when it sits past the counted rows; any other
        // active owner seat is the fallback.
        const namedOwner = (
          await ctx.db
            .query("memberships")
            .withIndex("by_user_status", (q) =>
              q.eq("userId", workspace.ownerUserId).eq("status", "active"),
            )
            .take(50)
        ).find((row) => row.workspaceId === workspace._id && row.role === "owner");
        const owner =
          namedOwner ??
          (await ctx.db
            .query("memberships")
            .withIndex("by_workspace_status_role", (q) =>
              q.eq("workspaceId", workspace._id).eq("status", "active").eq("role", "owner"),
            )
            .first());
        return {
          workspaceId: workspace._id,
          name: workspace.name,
          kind: workspace.kind ?? "company",
          ownerEmail: owner?.email ?? null,
          memberCount: Math.min(active.length, MEMBER_COUNT_CAP),
          memberCountCapped: active.length > MEMBER_COUNT_CAP,
          createdAt: workspace.createdAt,
        };
      }),
    );
    return { ...result, page };
  },
});
