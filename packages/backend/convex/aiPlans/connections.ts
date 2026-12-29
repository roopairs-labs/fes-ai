import { v } from "convex/values";

import { internalMutation, internalQuery } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { mutation, query, requireUserId } from "../membership/guard";
import type { PlanProblem } from "./problems";
import type { PlanModel } from "./providers";
import { findConnection, findSignIn, removeConnection } from "./rows";
import { canConnect } from "./switches";
import {
  AI_PLAN_PROVIDERS,
  aiPlanProvider,
  ownerFields,
  type AiPlanProvider,
  type PlanOwner,
  type SealedTokens,
  type SignInFailure,
} from "./tables";

/** All the browser ever learns about someone's plan, and only their own. */
export type AiPlanView = { provider: AiPlanProvider } & (
  | { status: "not_connected" }
  | { status: "waiting"; userCode: string; verificationUrl: string; expiresAt: number }
  | { status: "failed"; reason: SignInFailure }
  | { status: "connected"; label?: string; limitedUntil?: number; connectedAt: number }
  | { status: "needs_reconnect"; label?: string }
);

async function viewOf(ctx: QueryCtx, owner: PlanOwner): Promise<AiPlanView> {
  const { provider } = owner;
  const signIn = await findSignIn(ctx, owner);
  if (signIn?.state.kind === "waiting") {
    const { userCode, verificationUrl } = signIn.state;
    return { provider, status: "waiting", userCode, verificationUrl, expiresAt: signIn.expiresAt };
  }
  if (signIn?.state.kind === "failed") {
    return { provider, status: "failed", reason: signIn.state.reason };
  }
  const row = await findConnection(ctx, owner);
  if (!row) return { provider, status: "not_connected" };
  const { label, limitedUntil, createdAt } = row;
  return row.state.kind === "connected"
    ? { provider, status: "connected", label, limitedUntil, connectedAt: createdAt }
    : { provider, status: "needs_reconnect", label };
}

/** The caller's plans, one entry for each provider that is switched on for them. */
export const list = query({
  args: {},
  handler: async (ctx): Promise<AiPlanView[]> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const { subject: userId } = identity;
    return await Promise.all(
      AI_PLAN_PROVIDERS.map((provider) => ({ userId, provider }))
        .filter(canConnect)
        .map((owner) => viewOf(ctx, owner)),
    );
  },
});

/** Works while a provider is switched off too. */
export const disconnect = mutation({
  args: { provider: aiPlanProvider },
  handler: async (ctx, { provider }): Promise<null> => {
    const row = await findConnection(ctx, { userId: await requireUserId(ctx), provider });
    if (row) await removeConnection(ctx, row);
    return null;
  },
});

/** Longer than any plan's limit lasts. */
const LONGEST_LIMIT_MS = 40 * 24 * 60 * 60_000;

/** The plan's limit is reached until then. */
export const limited = internalMutation({
  args: { id: v.id("aiPlanConnections"), until: v.number() },
  handler: async (ctx, { id, until }): Promise<null> => {
    const now = Date.now();
    if (until <= now || until > now + LONGEST_LIMIT_MS) return null;
    const row = await ctx.db.get(id);
    if (row?.state.kind === "connected") await ctx.db.patch(id, { limitedUntil: until });
    return null;
  },
});

/** Server only, when a reply starts: what the plan can use, as last heard. */
export const models = internalQuery({
  args: ownerFields,
  handler: async (
    ctx,
    owner,
  ): Promise<
    | { id: Id<"aiPlanConnections">; list: PlanModel[]; checkedAt: number }
    | { problem: PlanProblem }
  > => {
    if (!canConnect(owner)) return { problem: "off" };
    const row = await findConnection(ctx, owner);
    if (!row) return { problem: "not_connected" };
    if (row.state.kind === "needs_reconnect") return { problem: "needs_reconnect" };
    return { id: row._id, ...(row.models ?? { list: [], checkedAt: 0 }) };
  },
});

export type ConnectionInUse =
  | ({ id: Id<"aiPlanConnections"> } & SealedTokens)
  | { problem: PlanProblem };

/** Server only, before every model request. A query of its own reads the
 *  switch as it is now, however long the reply has been running. */
export const inUse = internalQuery({
  args: ownerFields,
  handler: async (ctx, owner): Promise<ConnectionInUse> => {
    if (!canConnect(owner)) return { problem: "off" };
    const row = await findConnection(ctx, owner);
    if (!row) return { problem: "not_connected" };
    if (row.state.kind === "needs_reconnect") return { problem: "needs_reconnect" };
    const { accessTokenCipher, refreshTokenCipher, expiresAt } = row.state;
    return { id: row._id, accessTokenCipher, refreshTokenCipher, expiresAt };
  },
});
