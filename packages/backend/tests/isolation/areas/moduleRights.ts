import { api } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

/** What an admin lets a member use, and what each person chose to show. */
export const moduleRights = defineArea({
  files: ["workspaceModules", "modulePreferences"],

  async seed(ctx, { company, workspaceId, member, me }) {
    const requests = company === "Beta";
    await ctx.db.insert("workspaceModules", {
      workspaceId, userId: member.userId, orders: true, requests, updatedBy: me.userId, updatedAt: NOW,
    });
    await ctx.db.insert("modulePreferences", { workspaceId, userId: me.userId, orders: true, requests, updatedAt: NOW });
    return {};
  },

  cases: (on) => [
    on.query(api.workspaceModules.mine, () => ({})),
    on.query(api.workspaceModules.member, (side) => ({ membershipId: side.memberSeat })),
    on.mutation(api.workspaceModules.setMember, (side) => ({
      expectedWorkspaceId: side.workspaceId,
      expectedActorUserId: side.me.userId,
      targetMembershipId: side.memberSeat,
      targetUserId: side.member.userId,
      module: "orders",
      enabled: false,
    })),
    on.query(api.modulePreferences.get, () => ({}), {
      acmeGets: (answer) => JSON.stringify(answer) === JSON.stringify({ orders: true, requests: false }),
    }),
    on.mutation(api.modulePreferences.save, (side) => ({
      expectedWorkspaceId: side.workspaceId, orders: true, requests: true,
    })),
    on.mutation(api.modulePreferences.change, (side) => ({
      expectedWorkspaceId: side.workspaceId,
      expectedUserId: side.me.userId,
      change: { kind: "toggle", module: "orders", visible: false },
    })),
  ],
});
