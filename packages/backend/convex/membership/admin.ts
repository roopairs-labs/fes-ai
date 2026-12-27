import { paginationOptsValidator } from "convex/server";

import type { Doc } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { plainLine } from "../listingText";
import { displayEmailFor, requirePlatformAdmin } from "./guard";

/* Platform admin tools across every Service Company workspace. */

/**
 * Workspaces one page starts with, whatever the client asks for. Not a hard
 * cap on what a page shows later: a reactive page's range is journaled by
 * the server and grows when workspaces are created inside it.
 */
export const ADMIN_WORKSPACE_PAGE_MAX = 50;

/**
 * Active seats counted per workspace before the count reads as "50+".
 *
 * Cheap and bounded on purpose: each workspace row reads at most
 * MEMBER_COUNT_CAP + 1 seats plus a handful for the owner lookup, so one
 * page reads about ADMIN_WORKSPACE_PAGE_MAX x 62 seat rows (about 3,100
 * documents), far inside the 32,000-document scan limit. When exact
 * counts at any size matter, replace this with the Convex Aggregate
 * component (@convex-dev/aggregate) namespaced by workspaceId and kept in
 * step in activateSeat (guard.ts) and seat removal (members.ts); see R2 in
 * docs/fes/convex-standard.md.
 */
export const MEMBER_COUNT_CAP = 50;

async function summarizeWorkspace(ctx: QueryCtx, workspace: Doc<"workspaces">) {
  const active = await ctx.db
    .query("memberships")
    .withIndex("by_workspace_status_role", (q) =>
      q.eq("workspaceId", workspace._id).eq("status", "active"),
    )
    .take(MEMBER_COUNT_CAP + 1);
  // The named owner's seat comes off their own (short) membership list, so
  // it is found even when it sits past the counted rows; any other active
  // owner seat is the fallback.
  const namedOwner = (
    await ctx.db
      .query("memberships")
      .withIndex("by_user_status", (q) =>
        q.eq("userId", workspace.ownerUserId).eq("status", "active"),
      )
      .take(10)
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
    name: plainLine(workspace.name),
    kind: workspace.kind ?? "company",
    ownerEmail: owner && (await displayEmailFor(ctx, owner.userId, owner.email)),
    memberCount: Math.min(active.length, MEMBER_COUNT_CAP),
    memberCountCapped: active.length > MEMBER_COUNT_CAP,
    createdAt: workspace.createdAt,
  };
}

/**
 * DEPRECATED: the pre-pagination admin list (`{}` in, an array out), kept
 * exactly as it was before `listWorkspacesPage` so a frontend built before
 * it keeps working: tabs left open across a deploy, and Vercel Instant
 * Rollback, which repoints the web app at an older build while this Convex
 * deployment stays live. The current frontend uses `listWorkspacesPage`.
 * Remove in a later release, once no deployed frontend calls it.
 */
export const listWorkspaces = query({
  args: {},
  handler: async (ctx) => {
    await requirePlatformAdmin(ctx);
    const workspaces = await ctx.db.query("workspaces").order("desc").take(500);
    return await Promise.all(
      workspaces.map(async (workspace) => {
        const rows = await ctx.db
          .query("memberships")
          .withIndex("by_workspace", (q) => q.eq("workspaceId", workspace._id))
          .take(1000);
        const active = rows.filter((row) => row.status === "active");
        const owner =
          active.find((row) => row.userId === workspace.ownerUserId && row.role === "owner") ??
          active.find((row) => row.role === "owner");
        return {
          workspaceId: workspace._id,
          name: workspace.name,
          kind: workspace.kind ?? "company",
          ownerEmail: owner?.email ?? null,
          memberCount: active.length,
          createdAt: workspace.createdAt,
        };
      }),
    );
  },
});

/**
 * Every workspace, newest first, one page at a time (`usePaginatedQuery`
 * with a "Load more workspaces" control on the Team screen).
 */
export const listWorkspacesPage = query({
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
      result.page.map((workspace) => summarizeWorkspace(ctx, workspace)),
    );
    return { ...result, page };
  },
});
