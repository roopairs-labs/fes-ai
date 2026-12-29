import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { BalanceUnavailable, lockBalance, releaseBalanceLock } from "./balanceLocks";

const HOLD_MS = 30 * 60 * 1_000;
const PAID_RESERVATION_USD = 0.000001;

export type ReplyHold = {
  lockId: string;
  leaseToken: string;
  expiresAt: number;
};

export type ReplyHoldResult =
  | { kind: "bypassed" }
  | { kind: "held"; hold: ReplyHold }
  | { kind: "busy" | "unavailable" | "insufficient" };

export async function holdReplyBalance(
  ctx: ActionCtx,
  input: {
    customerId: string;
    source: "shared" | "own_key" | "own_plan";
    pool: "included" | "extra" | "messages" | "unmetered";
    messageUnits?: number;
  },
): Promise<ReplyHoldResult> {
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  if (!secretKey || input.source !== "shared" || input.pool === "unmetered") {
    return { kind: "bypassed" };
  }
  const { customerId } = input;
  const leaseToken = crypto.randomUUID();
  const expiresAt = Date.now() + HOLD_MS;
  try {
    if (!await ctx.runMutation(internal.billing.leases.claimTurn, {
      customerId, token: leaseToken, expiresAt,
    })) return { kind: "busy" };
  } catch {
    return { kind: "unavailable" };
  }
  let pendingLock: ReplyHold | undefined;
  try {
    const pools = input.pool === "messages"
      ? ["messages"] as const
      : input.pool === "extra"
        ? ["extra_usage", "ai_cost"] as const
        : ["ai_cost", "extra_usage"] as const;
    for (const featureId of pools) {
      const lockId = `reply:${leaseToken}:${featureId}`;
      pendingLock = { lockId, leaseToken, expiresAt };
      if (await lockBalance(secretKey, {
        customerId, featureId, lockId, expiresAt,
        amount: featureId === "messages" ? (input.messageUnits ?? 1) : PAID_RESERVATION_USD,
      })) return { kind: "held", hold: pendingLock };
      pendingLock = undefined;
    }
    await releaseReplyLease(ctx, customerId, leaseToken);
    return { kind: "insufficient" };
  } catch {
    if (pendingLock) {
      await releaseBalanceLock(secretKey, customerId, pendingLock).catch(() => {});
    }
    await releaseReplyLease(ctx, customerId, leaseToken);
    return { kind: "unavailable" };
  }
}

async function releaseReplyLease(ctx: ActionCtx, customerId: string, token: string) {
  await ctx.runMutation(internal.billing.leases.release, { customerId, token }).catch(() => {
    console.warn("reply_billing_lease_release_deferred");
  });
}

export async function releaseUnusedReplyHold(ctx: ActionCtx, customerId: string, hold: ReplyHold) {
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  if (!secretKey) return;
  try {
    await releaseBalanceLock(secretKey, customerId, hold);
    await releaseReplyLease(ctx, customerId, hold.leaseToken);
  } catch (error) {
    if (!(error instanceof BalanceUnavailable)) console.warn("reply_billing_release_deferred");
  }
}
