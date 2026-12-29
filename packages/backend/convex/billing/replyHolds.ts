import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import {
  AI_COST_FEATURE_ID,
  EXTRA_USAGE_FEATURE_ID,
  GATE_SENTINEL_PREFIX,
  MESSAGES_GATE,
  REPLY_BALANCE_UNAVAILABLE,
  USAGE_FEATURE_ID,
  USAGE_GATE,
  type BillingCustomer,
} from "../inference/billing";
import { FREE_MESSAGES_FEATURE_ID, recordCharge } from "../usageLedger";
import { ACCESS_ENDED_NOTICE } from "../membership/guard";
import { lockBalance, releaseBalanceLock, type BalanceHold } from "./balanceLocks";

const HOLD_MS = 30 * 60 * 1_000;
const REPLY_RESERVATION_USD = 0.01;

export function usesSharedReplyBalance(route: { kind: "plan" | "key" } | { kind: "openrouter"; source: "user" | "deployment" | "workspace" }) {
  return route.kind === "openrouter" && route.source === "deployment";
}

export function createReplyBilling(
  ctx: ActionCtx,
  customerId: string,
  {
    shared,
    isPaid,
    unmetered,
    workspaceId,
    messageUnits = 1,
    customer,
    allowed,
  }: {
    shared: boolean;
    isPaid: boolean;
    unmetered: boolean;
    workspaceId?: Id<"workspaces">;
    messageUnits?: number;
    customer?: BillingCustomer | null;
    allowed?: () => Promise<boolean>;
  },
) {
  const billingSecret = process.env.AUTUMN_SECRET_KEY;
  const secretKey = shared ? billingSecret : undefined;
  let hold: BalanceHold | undefined;

  async function release() {
    if (!secretKey || !hold) return;
    const unusedHold = hold;
    hold = undefined;
    await releaseBalanceLock(secretKey, customerId, unusedHold).catch(() => {
      console.warn("reply_billing_release_deferred");
    });
  }

  return {
    async reserve(): Promise<{ message: string; status: 402 | 403 | 503 } | null> {
      if (!secretKey || unmetered || (!isPaid && !(messageUnits > 0))) return null;
      const pools = isPaid
        ? [[AI_COST_FEATURE_ID, USAGE_FEATURE_ID], [EXTRA_USAGE_FEATURE_ID, EXTRA_USAGE_FEATURE_ID]] as const
        : [[FREE_MESSAGES_FEATURE_ID, FREE_MESSAGES_FEATURE_ID]] as const;
      for (const [featureId, pool] of pools) {
        if (allowed && !(await allowed())) return { message: ACCESS_ENDED_NOTICE, status: 403 };
        const balance = customer?.features?.[pool]?.balance;
        const amount = isPaid
          ? Math.min(REPLY_RESERVATION_USD, typeof balance === "number" && balance > 0 ? balance : REPLY_RESERVATION_USD)
          : messageUnits;
        const reserve = { lockId: `reply:${crypto.randomUUID()}`, expiresAt: Date.now() + HOLD_MS, pool: featureId, amount };
        hold = reserve;
        try {
          if (await lockBalance(secretKey, { customerId, featureId, ...reserve })) return null;
          hold = undefined;
        } catch {
          await release();
          return { message: REPLY_BALANCE_UNAVAILABLE, status: 503 };
        }
      }
      return { message: `${GATE_SENTINEL_PREFIX}${isPaid ? USAGE_GATE.sentinel : MESSAGES_GATE.sentinel}`, status: 402 };
    },
    async book(args: Omit<Parameters<typeof recordCharge>[1], "customerId" | "workspaceId" | "balanceHold">) {
      if (!hold) return null;
      const charge = await recordCharge(ctx, { ...args, customerId, workspaceId, balanceHold: hold });
      if (charge) hold = undefined;
      return charge;
    },
    async bookModel({ assistantId, streamId, cost, usageFactor, worked }: {
      assistantId: Id<"messages">;
      streamId: string;
      cost: number;
      usageFactor: number;
      worked: boolean;
    }) {
      if (!worked || unmetered || (billingSecret && !hold)) return null;
      const feature = isPaid ? AI_COST_FEATURE_ID : FREE_MESSAGES_FEATURE_ID;
      const charge = await recordCharge(ctx, {
        customerId,
        workspaceId,
        assistantId,
        assistantAttempt: { kind: "standard", id: streamId },
        idempotencyKey: `${assistantId}:${streamId}:${isPaid ? "ai" : "message"}`,
        feature,
        source: isPaid ? "assistant_turn" : "assistant_turn_free",
        amount: hold ? (isPaid ? cost * usageFactor : messageUnits) : 0,
        messageCost: cost,
        balanceHold: hold,
      });
      if (charge) hold = undefined;
      return charge?._id ?? null;
    },
    release,
  };
}
