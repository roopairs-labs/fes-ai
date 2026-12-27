import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

/** Teams, people on a chat, guests and admin read. No function takes their ids yet, so every other case shows it leaves them alone. */
export const teams = defineArea({
  files: [],
  async seed(ctx, { company, tag, workspaceId, owner, me, thread }) {
    const { userId } = me;
    const teamId = await ctx.db.insert("teams", { workspaceId, name: `${company} night crew`, createdBy: userId, createdAt: NOW });
    await ctx.db.insert("teamMembers", { teamId, workspaceId, userId, active: true, addedBy: userId, addedAt: NOW });
    await ctx.db.insert("threadParticipants", { threadId: thread, workspaceId, userId, active: true, addedBy: userId, addedAt: NOW });
    await ctx.db.insert("threadGuests", {
      threadId: thread, workspaceId, email: `contractor@${tag}.test`, tokenHash: `guest-link-to-${tag}`, status: "pending",
      invitedBy: userId, createdAt: NOW, expiresAt: NOW + 60_000,
    });
    await ctx.db.insert("adminReadAudit", {
      workspaceId, threadId: thread, adminUserId: userId, action: "open", at: NOW, expiresAt: NOW + 60_000,
    });
    await ctx.db.insert("adminReadNotices", { workspaceId, userId, acknowledgedAt: NOW });
    await ctx.db.insert("workspaceEvents", {
      workspaceId, at: NOW, actorUserId: userId, event: { kind: "member_joined", userId, role: "member" },
    });
    if (me === owner) await ctx.db.insert("adminReadAnnouncements", { workspaceId, announcedAt: NOW, announcedBy: userId });
    return {};
  },
  cases: () => [],
});
