import { api } from "../../../convex/_generated/api";
import { utcDay } from "../../../convex/freeTier/policy";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const USED = { Acme: 7, Beta: 2 };

/** The free messages a workspace shares. */
export const freeMessages = defineArea({
  files: ["freeTier/usage"],

  /* Only the owner has sent any. What somebody used before they left Acme goes
     with them, so it would show at Beta, and it should. */
  async seed(ctx, { company, owner, me }) {
    if (me !== owner) return {};
    await ctx.db.insert("freeUsageDaily", {
      day: utcDay(NOW), counter: `user:${owner.userId}`, count: USED[company],
    });
    return {};
  },

  cases: (on) => [
    on.query(api.freeTier.usage.status, () => ({ day: utcDay(NOW) }), {
      acmeGets: (answer) => (answer as { used?: number } | null)?.used === USED.Acme,
    }),
  ],

  exempt: {
    "freeTier/usage:claimFreeMessage": "Internal. A turn passes the id of whoever sent it, and the pool is looked up from their own seat.",
    "freeTier/usage:returnForStream": "Internal. A turn passes its own stream id, and gives back only what that run took.",
    "freeTier/usage:pruneFreeUsage": "Internal. It drops every count older than a week, whoever it belongs to.",
  },
});
