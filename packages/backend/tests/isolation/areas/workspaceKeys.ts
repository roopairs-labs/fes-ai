import { api } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const LAST4 = { Acme: "acme", Beta: "beta" };

/** A workspace's own model key. The cipher is a stand-in: these cases never open it. */
export const workspaceKeys = defineArea({
  files: ["workspaceModelKeys/manage", "workspaceModelKeys/switch"],

  async seed(ctx, { company, workspaceId, owner, me }) {
    if (me !== owner) return {};
    await ctx.db.insert("workspaceKeyRemovals", { workspaceId, generation: 0 });
    await ctx.db.insert("workspaceModelKeys", {
      workspaceId,
      provider: "openrouter",
      keyCipher: `sealed-for-the-suite-${company.toLowerCase()}`,
      last4: LAST4[company],
      status: "valid",
      verifiedAt: NOW,
      addedByUserId: owner.userId,
      addedByName: owner.name,
      addedAt: NOW,
    });
    return {};
  },

  cases: (on) => [
    on.query(api.workspaceModelKeys.manage.settings, () => ({}), {
      acmeGets: (answer) => (answer as { key?: { last4?: string } } | null)?.key?.last4 === LAST4.Acme,
    }),
    on.mutation(api.workspaceModelKeys.manage.remove, () => ({})),
  ],

  exempt: {
    "workspaceModelKeys/manage:save":
      "Calls the provider, and the suite makes no network calls. It saves only for the caller's own admin seat.",
    "workspaceModelKeys/manage:recheck":
      "Calls the provider, and the suite makes no network calls. It checks the key on the caller's own admin seat.",
    "workspaceModelKeys/manage:keyForAdmin":
      "Internal. A recheck passes the id of whoever called it, and the row comes from their own seat.",
    "workspaceModelKeys/manage:keyForReply":
      "Internal. A reply passes the id of whoever asked for it, and the row comes from their own seat.",
    "workspaceModelKeys/manage:boundKeyForReply":
      "Internal. A reply passes the workspace and row it was sent on, and reads only that row.",
    "workspaceModelKeys/manage:stillSeatedIn":
      "Internal. A bound reply checks the caller still has an active seat in the workspace it was sent from, and does not read the key.",
    "workspaceModelKeys/manage:basisForSave":
      "Internal. A save passes the workspace it started in, and reads only that workspace's row.",
    "workspaceModelKeys/manage:storeKey":
      "Internal. Saving passes the workspace and row it started with, and writes only there.",
    "workspaceModelKeys/manage:recordCheck":
      "Internal. A recheck passes the row its own seat just read, and writes only when the cipher still matches.",
  },
});
