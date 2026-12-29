import { query } from "../membership/guard";
import { canAnswerChats } from "./chat";
import { holdOn } from "./controls";
import { arranged } from "./order";
import type { PlanModel } from "./providers";
import { findConnection } from "./rows";
import { canConnect } from "./switches";
import { AI_PLAN_PROVIDERS, type AiPlanProvider } from "./tables";

/** A connected plan as the model menu gets it: its models and nothing else. */
export type PlanMenu = { provider: AiPlanProvider; models: PlanModel[] };

/** The caller's plans that can answer a chat now, in their order. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<PlanMenu[]> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const { subject: userId } = identity;
    const plans = await Promise.all(
      AI_PLAN_PROVIDERS.filter((provider) => canAnswerChats(provider) && canConnect({ userId, provider })).map(
        async (provider): Promise<PlanMenu | null> => {
          const row = await findConnection(ctx, { userId, provider });
          if (row?.state.kind !== "connected" || (await holdOn(ctx, userId, row))) return null;
          return { provider, models: row.models?.list ?? [] };
        },
      ),
    );
    return await arranged(
      ctx,
      userId,
      plans.filter((plan) => plan !== null),
    );
  },
});
