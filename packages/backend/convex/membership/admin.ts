import { query } from "../_generated/server";
import { requirePlatformAdmin } from "./guard";

/* Platform admin tools across every Service Company workspace. */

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
