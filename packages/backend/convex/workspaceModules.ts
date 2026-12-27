import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  activeMembershipFor,
  appError,
  existingSeatMutation,
  membershipError,
  query,
  roleAtLeast,
  type Role,
} from "./membership/guard";
import { PERMISSIONS } from "./membership/permissions";
import { roleValidator } from "./membership/validators";
import { recordWorkspaceEvent } from "./workspaceEvents/record";
import {
  ALL_MODULES,
  MODULE_KEYS,
  moduleLabels,
  MODULES,
  perModule,
  savedModules,
  type ModuleFlags,
  type ModuleKey,
} from "./workspaceModules/registry";
import { moduleNameValidator } from "./workspaceModules/tables";

/* Which modules (workspaceModules/registry.ts) each ordinary member may use,
   decided by the owners and admins of their workspace. This is access, not
   navigation: every public function of a module calls requireModule against
   the caller's live seat, so hiding a tab is never the only barrier.

   Authority always comes from the caller's active seat. The expected
   workspace, actor and target membership ids a client sends are stale-click
   checks only; the target user id picks whose switch changes and must hold
   an active seat in the caller's own workspace. */

type Seat = { workspaceId: Id<"workspaces">; userId: string; role: Role };

async function findRow(ctx: QueryCtx, workspaceId: Id<"workspaces">, userId: string) {
  return await ctx.db
    .query("workspaceModules")
    .withIndex("by_workspaceId_and_userId", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", userId),
    )
    .unique();
}

function effective(role: Role, row: Doc<"workspaceModules"> | null): ModuleFlags {
  if (roleAtLeast(role, "admin") || !row) return ALL_MODULES;
  return savedModules(row);
}

/** The modules this seat may use right now. */
export async function rightsFor(ctx: QueryCtx | MutationCtx, seat: Seat): Promise<ModuleFlags> {
  if (roleAtLeast(seat.role, "admin")) return ALL_MODULES;
  return effective(seat.role, await findRow(ctx, seat.workspaceId, seat.userId));
}

/** What a member reads when they reach for a module that's off for them. */
export function turnedOffText(module: ModuleKey): string {
  return `Your access to ${MODULES[module].label} is turned off in this workspace. Ask a workspace admin to turn it on.`;
}

/**
 * Throws MODULE_DISABLED when the seat's workspace turned this module off
 * for them. Pass the context requireMember returned, never client input.
 */
export async function requireModule(
  ctx: QueryCtx | MutationCtx,
  seat: Seat,
  module: ModuleKey,
  expectedActorUserId?: string,
): Promise<void> {
  // A queued click must not be attributed to the next person on a shared device.
  if (expectedActorUserId !== undefined && expectedActorUserId !== seat.userId) {
    throw appError("ACCOUNT_CHANGED", "Your account changed. Reload and try again.");
  }
  if ((await rightsFor(ctx, seat))[module]) return;
  throw new ConvexError({ code: "MODULE_DISABLED", module, message: turnedOffText(module) });
}

/** Whether an admin turned this module off for them. False for anyone
 *  without a seat: no admin decides for them. */
export async function isTurnedOff(
  ctx: QueryCtx | MutationCtx | ActionCtx,
  userId: string,
  module: ModuleKey,
): Promise<boolean> {
  if (!("db" in ctx)) return await ctx.runQuery(internal.workspaceModules.turnedOff, { userId, module });
  const seat = await activeMembershipFor(ctx, userId);
  return seat !== null && !(await rightsFor(ctx, seat))[module];
}

/** isTurnedOff for an action, which can't read the database itself. */
export const turnedOff = internalQuery({
  args: { userId: v.string(), module: moduleNameValidator },
  returns: v.boolean(),
  handler: async (ctx, { userId, module }): Promise<boolean> => await isTurnedOff(ctx, userId, module),
});

/** For a module people without a seat have too. Plain text, unlike
 *  requireModule: the chat and those pages show the words of an error only
 *  when they are all it holds. */
export async function refuseWhenTurnedOff(
  ctx: QueryCtx | MutationCtx | ActionCtx,
  userId: string,
  module: ModuleKey,
): Promise<void> {
  if (await isTurnedOff(ctx, userId, module)) throw new ConvexError(turnedOffText(module));
}

async function callerSeat(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw membershipError("NOT_SIGNED_IN");
  return { userId: identity.subject, seat: await activeMembershipFor(ctx, identity.subject) };
}

const rightsFields = perModule(() => v.boolean());

/** The caller's own rights in their current workspace, or null with no seat. */
export const mine = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ workspaceId: v.id("workspaces"), userId: v.string(), role: roleValidator, ...rightsFields }),
  ),
  handler: async (ctx) => {
    const { userId, seat } = await callerSeat(ctx);
    if (!seat) return null;
    const rights = await rightsFor(ctx, seat);
    return { workspaceId: seat.workspaceId, userId, role: seat.role, ...rights };
  },
});

/**
 * One seat's rights for the admin editor. Owners and admins only. Null when
 * the seat is missing, removed or in another workspace, so a foreign id
 * reads like a missing one.
 */
export const member = query({
  args: { membershipId: v.id("memberships") },
  returns: v.union(
    v.null(),
    v.object({
      workspaceId: v.id("workspaces"),
      userId: v.string(),
      member: v.object({
        membershipId: v.id("memberships"),
        userId: v.string(),
        role: roleValidator,
        ...rightsFields,
        configurable: v.boolean(),
        updatedAt: v.union(v.number(), v.null()),
      }),
    }),
  ),
  handler: async (ctx, { membershipId }) => {
    const { userId, seat } = await callerSeat(ctx);
    if (!seat) throw membershipError("NOT_A_MEMBER");
    if (!roleAtLeast(seat.role, PERMISSIONS.team.setModules)) throw membershipError("FORBIDDEN");
    const target = await ctx.db.get(membershipId);
    if (!target || target.status !== "active" || target.workspaceId !== seat.workspaceId) {
      return null;
    }
    const row = await findRow(ctx, seat.workspaceId, target.userId);
    return {
      workspaceId: seat.workspaceId,
      userId,
      member: {
        membershipId: target._id,
        userId: target.userId,
        role: target.role,
        ...effective(target.role, row),
        configurable: target.role === "member",
        updatedAt: row?.updatedAt ?? null,
      },
    };
  },
});

/**
 * Turns one module on or off for one ordinary member. Desired state, so a
 * repeated click writes nothing, and the other modules are never touched.
 * existingSeatMutation refuses callers without a seat, so this never seats
 * a platform admin as a side effect.
 */
export const setMember = existingSeatMutation({
  args: {
    expectedWorkspaceId: v.id("workspaces"),
    expectedActorUserId: v.string(),
    targetMembershipId: v.id("memberships"),
    targetUserId: v.string(),
    module: moduleNameValidator,
    enabled: v.boolean(),
  },
  returns: v.object({ workspaceId: v.id("workspaces"), userId: v.string(), ...rightsFields }),
  handler: async (ctx, args) => {
    const { userId, seat } = await callerSeat(ctx);
    if (!seat) throw membershipError("NOT_A_MEMBER");
    if (userId !== args.expectedActorUserId) {
      throw appError("ACCOUNT_CHANGED", "You signed in as someone else. Reload and try again.");
    }
    if (seat.workspaceId !== args.expectedWorkspaceId) {
      throw appError("WORKSPACE_CHANGED", "Your workspace changed. Reload and try again.");
    }
    if (!roleAtLeast(seat.role, PERMISSIONS.team.setModules)) throw membershipError("FORBIDDEN");
    const target = await activeMembershipFor(ctx, args.targetUserId);
    if (!target || target.workspaceId !== seat.workspaceId) {
      throw appError("NOT_FOUND", "That person is not in your workspace.");
    }
    if (target._id !== args.targetMembershipId) {
      throw appError("MEMBER_CHANGED", "That person's seat changed. Reload and try again.");
    }
    if (target.role !== "member") {
      throw appError("FULL_ACCESS_ROLE", `Owners and admins always have ${moduleLabels(MODULE_KEYS)}.`);
    }
    const row = await findRow(ctx, seat.workspaceId, target.userId);
    const current = effective(target.role, row);
    const next = { ...current, [args.module]: args.enabled };
    if (current[args.module] !== args.enabled) {
      const change = { [args.module]: args.enabled, updatedBy: userId, updatedAt: Date.now() };
      if (row) await ctx.db.patch(row._id, change);
      else await ctx.db.insert("workspaceModules", {
        workspaceId: seat.workspaceId,
        userId: target.userId,
        ...next,
        updatedBy: userId,
        updatedAt: change.updatedAt,
      });
      await recordWorkspaceEvent(ctx, seat, {
        kind: "module_switched", userId: target.userId, module: args.module, on: args.enabled,
      });
    }
    return { workspaceId: seat.workspaceId, userId: target.userId, ...next };
  },
});
