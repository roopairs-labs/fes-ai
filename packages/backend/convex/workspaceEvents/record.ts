import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { WorkspaceEvent } from "./validators";

type WithoutName<T> = T extends unknown ? Omit<T, "name"> : never;

/** Their name now, also when the account was just deleted: the Clerk mirror
 *  keeps it. Without one, what their latest seat in this workspace says, or the
 *  verified address the Team page shows. */
async function nameOf(ctx: MutationCtx, workspaceId: Id<"workspaces">, userId: string) {
  const account = await ctx.db
    .query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", userId))
    .first();
  const mirrored = account?.name?.trim();
  if (mirrored) return mirrored;
  const seats = ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId));
  let latest: Doc<"memberships"> | undefined;
  for await (const seat of seats) {
    if (seat.workspaceId === workspaceId && (!latest || seat.updatedAt >= latest.updatedAt)) latest = seat;
  }
  if (!latest) return undefined;
  return latest.name?.trim() || (account?.primaryEmailVerified && account.primaryEmail) || latest.email || undefined;
}

/**
 * Adds one line to the workspace's audit log. Call it in the mutation that
 * makes the change, after the write, and only when something changed. Names
 * are filled in here. `actor` is the member who did it; leave `userId` out
 * when FES AI did it itself.
 */
export async function recordWorkspaceEvent(
  ctx: MutationCtx,
  actor: { workspaceId: Id<"workspaces">; userId?: string },
  event: WithoutName<WorkspaceEvent>,
): Promise<void> {
  const { workspaceId, userId } = actor;
  await ctx.db.insert("workspaceEvents", {
    workspaceId,
    at: Date.now(),
    ...(userId ? { actorUserId: userId, actorName: await nameOf(ctx, workspaceId, userId) } : {}),
    event: "userId" in event ? { ...event, name: await nameOf(ctx, workspaceId, event.userId) } : event,
  });
}
