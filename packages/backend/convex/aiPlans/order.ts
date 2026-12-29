import { ConvexError, v } from "convex/values";

import type { QueryCtx } from "../_generated/server";
import { mutation, query, requireUserId } from "../membership/guard";
import { findKey } from "../modelKeys/manage";
import { MODEL_KEY_PROVIDERS } from "../modelKeys/providers";
import { providersOn } from "../modelKeys/switches";
import { hasControls, workspaceAllows } from "./controls";
import { findConnection } from "./rows";
import { canConnect } from "./switches";
import { AI_PLAN_PROVIDERS, connectionProvider, type ConnectionProvider } from "./tables";

/* The order someone arranges their plans and keys in. It orders the plans in
   the model menu. */

export type Connection = {
  provider: ConnectionProvider;
  kind: "plan" | "key";
  paused: boolean;
};

/** Where each comes until someone says otherwise. */
const DEFAULT_ORDER: readonly ConnectionProvider[] = [...AI_PLAN_PROVIDERS, ...MODEL_KEY_PROVIDERS];

export function findOrder(ctx: QueryCtx, userId: string) {
  return ctx.db
    .query("aiPlanOrders")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

/** `items` as this person arranged them, anything they haven't placed last. */
export async function arranged<Item extends { provider: ConnectionProvider }>(
  ctx: QueryCtx,
  userId: string,
  items: Item[],
): Promise<Item[]> {
  const saved = (await findOrder(ctx, userId))?.order ?? [];
  const order = [...saved, ...DEFAULT_ORDER.filter((provider) => !saved.includes(provider))];
  return items.toSorted((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider));
}

/** Someone's connected plans and saved keys, in their order. None while their
 *  workspace doesn't allow them. */
export async function connectionsOf(ctx: QueryCtx, userId: string): Promise<Connection[]> {
  if (!hasControls(userId) || !(await workspaceAllows(ctx, userId))) return [];

  const plans = await Promise.all(
    AI_PLAN_PROVIDERS.filter((provider) => canConnect({ userId, provider })).map(
      async (provider): Promise<Connection | null> => {
        const row = await findConnection(ctx, { userId, provider });
        return row && { provider, kind: "plan", paused: row.pausedAt !== undefined };
      },
    ),
  );
  const keys = await Promise.all(
    providersOn().map(async (provider): Promise<Connection | null> => {
      const row = await findKey(ctx, userId, provider);
      return row && { provider, kind: "key", paused: row.pausedAt !== undefined };
    }),
  );
  return await arranged(
    ctx,
    userId,
    [...plans, ...keys].filter((entry) => entry !== null),
  );
}

/** The caller's connected plans and saved keys, in their order. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<Connection[]> => {
    const identity = await ctx.auth.getUserIdentity();
    return identity ? await connectionsOf(ctx, identity.subject) : [];
  },
});

/** What was saved for anything not listed now is kept, after the list, so it
 *  comes back in the same place among the others it had. */
export const save = mutation({
  args: { order: v.array(connectionProvider) },
  handler: async (ctx, { order }): Promise<null> => {
    const userId = await requireUserId(ctx);
    if (!hasControls(userId)) return null;
    if (new Set(order).size !== order.length) {
      throw new ConvexError("Each provider can only be in your order once.");
    }
    const last = await findOrder(ctx, userId);
    const merged = [...order, ...(last?.order.filter((provider) => !order.includes(provider)) ?? [])];
    if (last) await ctx.db.patch(last._id, { order: merged });
    else await ctx.db.insert("aiPlanOrders", { userId, order: merged });
    return null;
  },
});
