import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";

function leaseFor(ctx: MutationCtx, customerId: string) {
  return ctx.db.query("billingLeases")
    .withIndex("by_customerId", (q) => q.eq("customerId", customerId))
    .unique();
}

async function claim(
  ctx: MutationCtx,
  entry: {
    customerId: string;
    token: string;
    expiresAt: number;
    chargeId?: Id<"usageCharges">;
  },
) {
  const lease = await leaseFor(ctx, entry.customerId);
  if (!lease) {
    await ctx.db.insert("billingLeases", entry);
    return true;
  }
  if (lease.expiresAt > Date.now()) return false;
  if (lease.chargeId && lease.chargeId !== entry.chargeId) {
    const charge = await ctx.db.get(lease.chargeId);
    if (charge?.status === "pending" &&
        (charge.extraPortion !== undefined || charge.balanceHold !== undefined)) return false;
  }
  await ctx.db.replace(lease._id, entry);
  return true;
}

export const claimTurn = internalMutation({
  args: { customerId: v.string(), token: v.string(), expiresAt: v.number() },
  handler: claim,
});

export const claimCharge = internalMutation({
  args: { chargeId: v.id("usageCharges"), token: v.string(), expiresAt: v.number() },
  handler: async (ctx, args) => {
    const charge = await ctx.db.get(args.chargeId);
    if (!charge || charge.status !== "pending") return { kind: "finished" } as const;
    if (await claim(ctx, { ...args, customerId: charge.customerId })) {
      return { kind: "claimed", charge, expiresAt: args.expiresAt } as const;
    }
    return { kind: "busy" } as const;
  },
});

export async function ownsChargeAttempt(
  ctx: MutationCtx,
  customerId: string,
  token: string,
  { allowExpired = false }: { allowExpired?: boolean } = {},
) {
  const lease = await leaseFor(ctx, customerId);
  return lease?.token === token && (allowExpired || lease.expiresAt > Date.now());
}

export async function handoffToCharge(
  ctx: MutationCtx,
  customerId: string,
  token: string,
  chargeId: Id<"usageCharges">,
) {
  const lease = await leaseFor(ctx, customerId);
  if (lease?.token === token) await ctx.db.patch(lease._id, { chargeId, expiresAt: Date.now() });
}

export const release = internalMutation({
  args: { customerId: v.string(), token: v.string() },
  handler: async (ctx, { customerId, token }) => {
    const lease = await leaseFor(ctx, customerId);
    if (lease?.token === token) await ctx.db.delete(lease._id);
  },
});

export const finishChargeAttempt = internalMutation({
  args: { customerId: v.string(), token: v.string() },
  handler: async (ctx, { customerId, token }) => {
    const lease = await leaseFor(ctx, customerId);
    if (lease?.token !== token) return;
    const charge = lease.chargeId ? await ctx.db.get(lease.chargeId) : null;
    if (charge?.status === "pending" &&
        (charge.extraPortion !== undefined || charge.balanceHold !== undefined)) {
      await ctx.db.patch(lease._id, { expiresAt: Date.now() });
    } else {
      await ctx.db.delete(lease._id);
    }
  },
});

export const prune = internalMutation({
  args: { now: v.number(), limit: v.number() },
  handler: async (ctx, { now, limit }) => {
    const expired = await ctx.db.query("billingLeases")
      .withIndex("by_expiresAt", (q) => q.lte("expiresAt", now))
      .take(limit);
    for (const lease of expired) {
      if (lease.chargeId && (await ctx.db.get(lease.chargeId))?.status === "pending") continue;
      await ctx.db.delete(lease._id);
    }
  },
});
