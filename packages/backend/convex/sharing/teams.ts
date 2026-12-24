import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { activeMembershipFor } from "../membership/guard";

/* Team membership reads (design doc, section 3.4). The one place that
   answers "which teams is this person on?", for the Team chat audience and
   for module entitlements. Every answer is scoped to the person's active
   workspace seat: a team in another workspace, an archived team, a removed
   team membership, or a person without an active seat in that workspace
   yields nothing. All reads are indexed and bounded. */

type DbCtx = QueryCtx | MutationCtx;

/** Upper bound on team memberships read for one person in one workspace. */
export const MAX_TEAMS_PER_MEMBER = 100;

async function hasActiveSeatIn(
  ctx: DbCtx,
  workspaceId: Id<"workspaces">,
  userId: string,
): Promise<boolean> {
  const seat = await activeMembershipFor(ctx, userId);
  return seat !== null && seat.workspaceId === workspaceId;
}

/** Active, unarchived teams of `userId` in `workspaceId`, if that is their active workspace. */
export async function teamIdsFor(
  ctx: DbCtx,
  { workspaceId, userId }: { workspaceId: Id<"workspaces">; userId: string },
): Promise<Id<"teams">[]> {
  if (!(await hasActiveSeatIn(ctx, workspaceId, userId))) return [];
  const rows = await ctx.db
    .query("teamMembers")
    .withIndex("by_workspace_user", (q) => q.eq("workspaceId", workspaceId).eq("userId", userId))
    .take(MAX_TEAMS_PER_MEMBER);
  const out: Id<"teams">[] = [];
  for (const row of rows) {
    if (row.removedAt !== undefined) continue;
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
  const rows = await ctx.db
    .query("teamMembers")
    .withIndex("by_team_user", (q) => q.eq("teamId", teamId).eq("userId", userId))
    .take(10);
  return rows.some((row) => row.removedAt === undefined && row.workspaceId === team.workspaceId);
}
