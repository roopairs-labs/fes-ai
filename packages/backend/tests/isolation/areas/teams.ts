import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

/** Teams and the admin read log. No public function takes their ids yet, so every other case shows it leaves them alone. */
export const teams = defineArea({
  files: [],
  async seed(ctx, { company, workspaceId, me, thread }) {
    const teamId = await ctx.db.insert("teams", { workspaceId, name: `${company} night crew`, createdBy: me.userId, createdAt: NOW });
    await ctx.db.insert("teamMembers", {
      teamId, workspaceId, userId: me.userId, active: true, addedBy: me.userId, addedAt: NOW,
    });
    await ctx.db.insert("adminReadAudit", {
      workspaceId, threadId: thread, adminUserId: me.userId, action: "open", at: NOW, expiresAt: NOW + 60_000,
    });
    return {};
  },
  cases: () => [],
});
