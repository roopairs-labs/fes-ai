import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalAction, internalMutation } from "../_generated/server";
import { accessGateFor, gatedFetch } from "../membership/accessGate";
import type { ConnectionInUse } from "./connections";
import { planFetch } from "./request";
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
    const connection: ConnectionInUse = await ctx.runQuery(internal.aiPlans.connections.inUse, owner);
    if ("problem" in connection) return null;
    const { id } = connection;
    const send = planFetch(ctx, owner, gatedFetch(accessGateFor(ctx, owner.userId)), id);
    const list = await plan.listModels(send).catch(() => null);
    if (list) await ctx.runMutation(internal.aiPlans.models.save, { id, list });
    else console.warn("ai_plan_models_unknown", { provider: owner.provider });
    return null;
  },
});

export const save = internalMutation({
  args: { id: v.id("aiPlanConnections"), list: v.array(planModel) },
  handler: async (ctx, { id, list }): Promise<null> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind === "connected") {
      await ctx.db.patch(id, { models: { list, checkedAt: Date.now() } });
    }
    return null;
  },
});
