import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalAction, internalMutation } from "../_generated/server";
import { accessGateFor, gatedFetch } from "../membership/accessGate";
import { planFetch } from "./request";
import { findConnection } from "./rows";
import { providerFor } from "./switches";
import { ownerFields, planModel } from "./tables";

/* Which models someone's plan can use, as the provider tells it. Kept with the
   connection, so nobody waits for the provider to see the list. */

/** Asks the provider. Without an answer the last list stays. */
export const refresh = internalAction({
  args: ownerFields,
  handler: async (ctx, owner): Promise<null> => {
    const plan = providerFor(owner.provider);
    if (!plan?.listModels) return null;
    const send = planFetch(ctx, owner, gatedFetch(accessGateFor(ctx, owner.userId)));
    const list = await plan.listModels(send).catch(() => null);
    if (list) await ctx.runMutation(internal.aiPlans.models.save, { ...owner, list });
    else console.warn("ai_plan_models_unknown", { provider: owner.provider });
    return null;
  },
});

export const save = internalMutation({
  args: { ...ownerFields, list: v.array(planModel) },
  handler: async (ctx, { list, ...owner }): Promise<null> => {
    const row = await findConnection(ctx, owner);
    if (row?.state.kind === "connected") {
      await ctx.db.patch(row._id, { models: { list, checkedAt: Date.now() } });
    }
    return null;
  },
});
