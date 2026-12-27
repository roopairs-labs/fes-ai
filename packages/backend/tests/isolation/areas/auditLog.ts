import { api } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

/** Who changed what in a workspace. Other areas' cases add to it. */
export const auditLog = defineArea({
  files: ["workspaceEvents/log"],

  async seed(ctx, { workspaceId, me: { userId } }) {
    await ctx.db.insert("workspaceEvents", {
      workspaceId, at: NOW, actorUserId: userId, event: { kind: "member_joined", userId, role: "member" },
    });
    return {};
  },

  cases: (on) => [
    on.query(api.workspaceEvents.log.list, () => ({ paginationOpts: { numItems: 10, cursor: null } })),
  ],
});
