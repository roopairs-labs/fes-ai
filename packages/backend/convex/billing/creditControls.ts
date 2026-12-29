import { v } from "convex/values";
import { z } from "zod";

import type { ActionCtx } from "../_generated/server";
import { PAID_PRODUCT_IDS } from "../inference/billing";
import { readJsonCapped } from "../inference/urlSafety";
import { action, appError } from "../membership/guard";

const FEATURE = "extra_usage";
const MIN_TOP_UP = 5;
const MAX_TOP_UP = 500;
const EXPAND = ["billing_controls.auto_topups.purchase_limit", "payment_method"];

const providerSettings = z.object({
  id: z.string(),
  currency: z.string().nullish(),
  payment_method: z.object({ type: z.string() }).nullish(),
  subscriptions: z.array(z.object({ plan_id: z.string(), status: z.string() })),
  purchases: z.array(z.object({ plan_id: z.string() })),
  billing_controls: z.object({
    auto_topups: z.array(z.object({
      feature_id: z.string(),
      enabled: z.boolean(),
      threshold: z.number(),
      quantity: z.number(),
      purchase_limit: z.object({
        limit_type: z.string().nullish(),
        limit: z.number().nullish(),
        interval: z.string().nullish(),
        interval_count: z.number().nullish(),
        amount: z.number().nullish(),
        next_reset_at: z.number().nullish(),
      }).nullish(),
      suspension: z.object({ reason: z.string() }).nullish(),
    })).default([]),
  }),
});

type Settings = z.infer<typeof providerSettings>;
type AutoTopUp = { enabled: boolean; amount: number; trigger: number; monthlyCap: number };

function validAmount(value: number, min: number, max: number) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function topUpConfig(settings: AutoTopUp) {
  const { enabled, amount, trigger, monthlyCap } = settings;
  if (!validAmount(amount, MIN_TOP_UP, MAX_TOP_UP)) {
    throw appError("TOPUP_AMOUNT", "Choose a top-up from $5 to $500 in whole dollars.");
  }
  if (!validAmount(monthlyCap, amount, Math.floor(Number.MAX_SAFE_INTEGER / 100))) {
    throw appError("TOPUP_CAP", "Set a monthly cap in whole dollars that covers at least one top-up.");
  }
  const cents = Math.round(trigger * 100);
  if (!validAmount(cents, 0, monthlyCap * 100) || trigger !== cents / 100) {
    throw appError("TOPUP_THRESHOLD", "Choose a balance from $0 up to your monthly cap.");
  }
  return {
    feature_id: FEATURE,
    enabled,
    threshold: trigger,
    quantity: amount,
    purchase_limit: { limit_type: "amount", limit: monthlyCap, interval: "month", interval_count: 1 },
  };
}

function creditSettings(data: Settings) {
  const prepaid = data.purchases.some(({ plan_id }) => plan_id === FEATURE);
  const paid = data.subscriptions.some(({ plan_id, status }) =>
    status === "active" && PAID_PRODUCT_IDS.some((id) => id === plan_id),
  );
  const canEnable = paid && prepaid && data.payment_method?.type === "card" &&
    (!data.currency || data.currency.toLowerCase() === "usd");
  const setting = data.billing_controls.auto_topups.find(({ feature_id }) => feature_id === FEATURE);
  const cap = setting?.purchase_limit;
  const monthlyCap = cap?.limit_type === "amount" && cap.interval === "month" &&
    cap.interval_count === 1 ? cap.limit ?? null : null;
  const spent = monthlyCap !== null ? cap?.amount ?? 0 : null;
  return {
    canEnable,
    enabled: setting?.enabled ?? false,
    amount: setting?.quantity ?? null,
    trigger: setting?.threshold ?? null,
    monthlyCap,
    spent,
    resetsAt: cap?.next_reset_at ?? null,
    paused: setting?.suspension?.reason === "consecutive_failures"
      ? "payment_failed" as const
      : setting?.suspension
        ? "payment_pending" as const
        : null,
  };
}

async function request(
  secretKey: string,
  endpoint: "customers.get" | "customers.update",
  body: object,
): Promise<unknown> {
  const result = await fetch(`https://api.useautumn.com/v1/${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
      "x-api-version": "2.8.0",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4_000),
  }).catch(() => null);
  if (result?.status === 200) {
    const payload = await readJsonCapped(result).catch(() => null);
    if (payload !== null) return payload;
  }
  throw appError("CREDITS_UNAVAILABLE", "We couldn’t confirm your automatic top-up settings. Check them before retrying.");
}

async function identify(ctx: ActionCtx) {
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  if (!secretKey) throw appError("BILLING_OFF", "Credits are not available right now.");
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw appError("SIGNED_OUT", "Sign in to manage your credits.");
  return { secretKey, customerId: identity.subject };
}

async function readSettings({ secretKey, customerId }: Awaited<ReturnType<typeof identify>>) {
  const response = await request(secretKey, "customers.get", { customer_id: customerId, expand: EXPAND });
  const parsed = providerSettings.safeParse(response);
  if (!parsed.success || parsed.data.id !== customerId) {
    throw appError("CREDITS_UNAVAILABLE", "We couldn’t load your automatic top-up settings. Try again.");
  }
  return creditSettings(parsed.data);
}

export const get = action({
  args: {},
  handler: async (ctx) => await readSettings(await identify(ctx)),
});

export const save = action({
  args: { enabled: v.boolean(), amount: v.number(), trigger: v.number(), monthlyCap: v.number() },
  handler: async (ctx, args) => {
    const identity = await identify(ctx);
    const config = topUpConfig(args);
    if (args.enabled && !(await readSettings(identity)).canEnable) {
      throw appError("TOPUP_NOT_READY", "Buy credits with a saved card before turning on automatic top-ups.");
    }
    await request(identity.secretKey, "customers.update", {
      customer_id: identity.customerId,
      billing_controls: { auto_topups: [config] },
    });
    const saved = await readSettings(identity);
    if (saved.enabled !== args.enabled || saved.monthlyCap !== args.monthlyCap ||
        saved.trigger !== args.trigger || saved.amount !== args.amount) {
      throw appError("CREDITS_UNAVAILABLE", "The saved settings haven’t appeared yet. Check them before retrying.");
    }
    return saved;
  },
});
