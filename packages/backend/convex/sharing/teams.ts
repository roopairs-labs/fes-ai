import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { activeMembershipFor, appError } from "../membership/guard";

/* Team membership (design doc, section 3.4). The one place that answers
   "which teams is this person on?", for the Team chat audience and for
   module entitlements, and the one writer of teamMembers rows.

   Every read is scoped to the person's active workspace seat: a team in
   another workspace, an archived team, an inactive team membership, or a
   person without an active seat in that workspace yields nothing. Reads use
   the active-only indexes, so removed history never counts toward a bound.

   Invariant: at most one teamMembers row per (team, user). addTeamMember
   reactivates that row instead of inserting a second. */

type DbCtx = QueryCtx | MutationCtx;

/** Most active teams one person can be on in one workspace. addTeamMember refuses past it. */
export const MAX_ACTIVE_TEAMS_PER_MEMBER = 50;

async function hasActiveSeatIn(
  ctx: DbCtx,
  workspaceId: Id<"workspaces">,
  userId: string,
): Promise<boolean> {
  const seat = await activeMembershipFor(ctx, userId);
  return seat !== null && seat.workspaceId === workspaceId;
}

function memberRow(ctx: DbCtx, teamId: Id<"teams">, userId: string) {
  return ctx.db
    .query("teamMembers")
    .withIndex("by_team_user", (q) => q.eq("teamId", teamId).eq("userId", userId))
    .first();
}

/** Active, unarchived teams of `userId` in `workspaceId`, if that is their active workspace. */
export async function teamIdsFor(
  ctx: DbCtx,
  { workspaceId, userId }: { workspaceId: Id<"workspaces">; userId: string },
): Promise<Id<"teams">[]> {
  if (!(await hasActiveSeatIn(ctx, workspaceId, userId))) return [];
  const rows = await ctx.db
    .query("teamMembers")
    .withIndex("by_workspace_user_active", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", userId).eq("active", true),
    )
    .take(MAX_ACTIVE_TEAMS_PER_MEMBER);
  const out: Id<"teams">[] = [];
  for (const row of rows) {
    const team = await ctx.db.get(row.teamId);
    if (!team || team.archivedAt !== undefined || team.workspaceId !== workspaceId) continue;
    if (!out.includes(row.teamId)) out.push(row.teamId);
  }
  return out;
}

/** True when `userId` is an active member of `teamId` and holds an active seat in its workspace. */
export async function isTeamMember(
  ctx: DbCtx,
  { teamId, userId }: { teamId: Id<"teams">; userId: string },
): Promise<boolean> {
  const team = await ctx.db.get(teamId);
  if (!team || team.archivedAt !== undefined) return false;
  if (!(await hasActiveSeatIn(ctx, team.workspaceId, userId))) return false;
  const row = await memberRow(ctx, teamId, userId);
  return row !== null && row.active && row.workspaceId === team.workspaceId;
}

/**
 * Adds `userId` to `teamId`, reactivating their earlier row if there is one.
 * Idempotent. The caller checks the actor's admin role; this checks the
 * target: an active seat in the team's workspace, an unarchived team, and
 * the active-team cap. Throws ConvexError codes TEAM_NOT_FOUND,
 * NOT_IN_WORKSPACE or TEAM_LIMIT.
 */
export async function addTeamMember(
  ctx: MutationCtx,
  { teamId, userId, addedBy }: { teamId: Id<"teams">; userId: string; addedBy: string },
): Promise<Id<"teamMembers">> {
  const team = await ctx.db.get(teamId);
  if (!team || team.archivedAt !== undefined) {
    throw appError("TEAM_NOT_FOUND", "That team does not exist.");
  }
  if (!(await hasActiveSeatIn(ctx, team.workspaceId, userId))) {
    throw appError("NOT_IN_WORKSPACE", "Only members of this workspace can join its teams.");
  }
  const existing = await memberRow(ctx, teamId, userId);
  if (existing?.active) return existing._id;
  const activeCount = (
    await ctx.db
      .query("teamMembers")
      .withIndex("by_workspace_user_active", (q) =>
        q.eq("workspaceId", team.workspaceId).eq("userId", userId).eq("active", true),
      )
      .take(MAX_ACTIVE_TEAMS_PER_MEMBER)
  ).length;
  if (activeCount >= MAX_ACTIVE_TEAMS_PER_MEMBER) {
    throw appError("TEAM_LIMIT", `A person can be on at most ${MAX_ACTIVE_TEAMS_PER_MEMBER} teams.`);
  }
  const now = Date.now();
  if (existing) {
    await ctx.db.patch(existing._id, {
      active: true,
      workspaceId: team.workspaceId,
      addedBy,
      addedAt: now,
      removedAt: undefined,
      removedBy: undefined,
    });
    return existing._id;
  }
  return await ctx.db.insert("teamMembers", {
    teamId,
    workspaceId: team.workspaceId,
    userId,
    active: true,
    addedBy,
    addedAt: now,
  });
}

/** Marks the (team, user) row inactive. Idempotent; a missing row is a no-op. */
export async function removeTeamMember(
  ctx: MutationCtx,
  { teamId, userId, removedBy }: { teamId: Id<"teams">; userId: string; removedBy: string },
): Promise<void> {
  const row = await memberRow(ctx, teamId, userId);
  if (!row || !row.active) return;
  await ctx.db.patch(row._id, { active: false, removedAt: Date.now(), removedBy });
}

/**
 * Deactivates every active team membership `userId` holds in `workspaceId`.
 * Called by membership/members.ts remove in the same mutation as the seat
 * removal, so rejoining the workspace later restores no team grants. The
 * active index plus the cap bound it: one read covers every active row.
 */
export async function deactivateTeamMembershipsFor(
  ctx: MutationCtx,
  { workspaceId, userId, removedBy }: { workspaceId: Id<"workspaces">; userId: string; removedBy: string },
): Promise<number> {
  const rows = await ctx.db
    .query("teamMembers")
    .withIndex("by_workspace_user_active", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", userId).eq("active", true),
    )
    .take(MAX_ACTIVE_TEAMS_PER_MEMBER + 1);
  const now = Date.now();
  for (const row of rows) {
    await ctx.db.patch(row._id, { active: false, removedAt: now, removedBy });
  }
  return rows.length;
}
