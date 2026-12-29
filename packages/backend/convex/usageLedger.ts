// Billing that survives a bad round trip.
//
// Every dollar Whirl charges is a call to Autumn's API, and that call fails the
// way network calls fail: slowly, occasionally, and silently. It used to run
// best-effort behind a 4s cap — so a turn whose deduction was still in flight
// when the cap expired was simply never billed, and nothing anywhere said so.
// An expensive turn is exactly the kind that takes long enough to lose.
//
// So a charge is written down BEFORE it is sent. `chargeUsage` opens a row,
// tries to settle it immediately, and leaves it `pending` if anything at all
// goes wrong; the sweeper cron retries pending rows with backoff until Autumn
// confirms. Idempotency keys make every replay a no-op, so retrying costs the
// customer nothing and losing a charge takes a sustained outage rather than one
// unlucky request. A caller with something to do between the two steps takes
// them itself: `recordCharge`, then `sendCharge`.

import { Autumn } from "autumn-js";
import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { balanceHoldValidator, settleBalanceHold, type BalanceHold } from "./billing/balanceLocks";
import { isUsageAttempt, usageAssistantAttempt, type UsageAssistantAttempt } from "./billing/usageFunding";
import { workspaceBillingTarget } from "./billing/workspace";
import {
  AI_COST_FEATURE_ID,
  EXTRA_USAGE_FEATURE_ID,
  SEARCH_FEATURE_ID,
  USAGE_FEATURE_ID,
} from "./inference/billing";
import { retryTransient } from "./inference/transient";
import { captureServerEvent } from "./posthog";
import { usageChargeFeatureValidator } from "./validators";

/** The free tier's meter: one unit per message rather than a dollar figure. */
export const FREE_MESSAGES_FEATURE_ID = "messages";

export type UsageChargeFeature =
  | typeof AI_COST_FEATURE_ID
  | typeof SEARCH_FEATURE_ID
  | typeof FREE_MESSAGES_FEATURE_ID;

// Roughly 30s, 2m, 8m, 30m, 2h, then hourly — an Autumn outage is ridden out
// without hammering it, and a transient blip clears on the first retry. Keep the
// total well under KEY_LIFETIME_MS, or charges are given up on before their last
// try.
const RETRY_BACKOFF_MS = [
  30_000, 120_000, 480_000, 1_800_000, 7_200_000, 3_600_000,
];
const MAX_ATTEMPTS = 8;

// Autumn remembers a key for 24 hours. After that it would take a charge it
// already has a second time, so an older one is given up on instead of sent. The
// hour to spare is for a send that starts just in time and takes long.
const KEY_LIFETIME_MS = 23 * 60 * 60 * 1000;

// Per sweep. Pending rows are a near-empty set in steady state; the cap only
// matters when draining a backlog after an outage. Charges go out one by one, so
// a sweep takes about 17 minutes if every one runs into SETTLE_TIMEOUT_MS, and
// Convex stops an action after 30.
const SWEEP_BATCH = 50;

// How long a settled charge is kept as a receipt before the sweeper drops it.
// Long enough to answer "was I billed for this?" about anything recent.
const RECEIPT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// A settle attempt gets far longer than the old 4s: the deduction is two
// sequential Autumn round trips, and the whole point is to let them finish.
// Blowing this only postpones the charge — the row stays pending.
const SETTLE_TIMEOUT_MS = 20_000;
const CLAIM_DELAYS_MS = [20, 40, 80, 160];

function autumnClient(): Autumn | null {
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  if (!secretKey) {
    console.error("usage_charge_no_autumn_key");
    return null;
  }
  return new Autumn({ secretKey });
}

function outlivedItsKey({ createdAt }: { createdAt: number }): boolean {
  return Date.now() - createdAt >= KEY_LIFETIME_MS;
}

// --- Ledger rows -------------------------------------------------------------

/**
 * Write a charge down. Returns the row to settle, or null when this exact
 * charge is already settled (or already in flight from another caller) — the
 * idempotency key is the identity of the charge, not of the call.
 *
 * `messageCost` is the raw provider cost to show on the assistant message,
 * before any usage multiplier; it lands here rather than on settle so the usage
 * tab updates with the reply instead of trailing the Autumn round trip.
 *
 * Neither this nor the settle moves the message's `updatedAt`. Both can land
 * after the reply is over, and a locked chat takes a new time to mean that
 * another tab changed it.
 */
export const openCharge = internalMutation({
  args: {
    customerId: v.string(),
    workspaceId: v.optional(v.id("workspaces")),
    idempotencyKey: v.string(),
    feature: usageChargeFeatureValidator,
    amount: v.number(),
    source: v.string(),
    assistantId: v.optional(v.id("messages")),
    assistantAttempt: v.optional(usageAssistantAttempt),
    messageCost: v.optional(v.number()),
    balanceHold: v.optional(balanceHoldValidator),
    scaleUsage: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<Id<"usageCharges"> | null> => {
    if (args.workspaceId && workspaceBillingTarget(args.workspaceId).customerId !== args.customerId) {
      throw new Error("The charge’s billing customer did not match its workspace.");
    }
    const existing = await ctx.db
      .query("usageCharges")
      .withIndex("by_idempotency_key", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey),
      )
      .first();
    if (existing) {
      // Already recorded. A pending row is handed back so the caller's attempt
      // counts as this row's retry rather than opening a duplicate. One that is
      // too old to send is left for the sweeper to give up on.
      return existing.status === "pending" && !outlivedItsKey(existing)
        ? existing._id
        : null;
    }

    if (args.assistantId && args.messageCost && args.messageCost > 0) {
      const assistant = await ctx.db.get(args.assistantId);
      if (assistant && isUsageAttempt(assistant, args.assistantAttempt)) {
        await ctx.db.patch(args.assistantId, {
          usageCost: (assistant.usageCost ?? 0) + args.messageCost,
        });
      }
    }

    // Nothing to report to Autumn (a $0 charge that existed only to write the
    // cost onto the message, or a 0× multiplier event) is born settled — the
    // sweeper should never pick up a row it can't do anything with. Any other
    // row falls due once its caller's own send has had its full time, so the
    // sweeper leaves a charge that is still on its way alone.
    const now = Date.now();
    const event = args.scaleUsage && args.amount > 0
      ? await ctx.runQuery(internal.admin.getActiveMultiplierInternal, {})
      : null;
    const amount = args.amount * (event?.multiplier ?? 1);
    const nothingToSend = !(amount > 0) && !args.balanceHold;
    const chargeId = await ctx.db.insert("usageCharges", {
      customerId: args.customerId,
      workspaceId: args.workspaceId,
      idempotencyKey: args.idempotencyKey,
      feature: args.feature,
      amount,
      status: nothingToSend ? "settled" : "pending",
      ...(nothingToSend ? { settledAt: now } : {}),
      attempts: 0,
      nextAttemptAt: now + SETTLE_TIMEOUT_MS,
      ...(args.assistantId ? { assistantId: args.assistantId } : {}),
      ...(args.assistantAttempt ? { assistantAttempt: args.assistantAttempt } : {}),
      source: args.source,
      createdAt: now,
      ...(args.balanceHold ? { balanceHold: args.balanceHold } : {}),
    });
    return chargeId;
  },
});

function ownsChargeAttempt(charge: Doc<"usageCharges">, token: string, allowExpired = false) {
  return charge.activeAttemptToken === token &&
    (allowExpired || (charge.activeAttemptUntil ?? 0) > Date.now());
}

export const claimCharge = internalMutation({
  args: { chargeId: v.id("usageCharges"), token: v.string(), expiresAt: v.number() },
  handler: async (ctx, { chargeId, token, expiresAt }) => {
    const charge = await ctx.db.get(chargeId);
    if (!charge || charge.status !== "pending") return { kind: "finished" } as const;
    const active = await ctx.db.query("usageCharges")
      .withIndex("by_customer_and_active_attempt", (q) => q
        .eq("customerId", charge.customerId)
        .eq("status", "pending")
        .gt("activeAttemptUntil", undefined))
      .unique();
    if (active) {
      if ((active.activeAttemptUntil ?? 0) > Date.now()) return { kind: "busy" } as const;
      if (active._id !== chargeId) {
        if (active.extraPortion !== undefined) return { kind: "busy" } as const;
        await ctx.db.patch(active._id, { activeAttemptToken: undefined, activeAttemptUntil: undefined });
      }
    }
    await ctx.db.patch(chargeId, { activeAttemptToken: token, activeAttemptUntil: expiresAt });
    return { kind: "claimed", charge, expiresAt } as const;
  },
});

export const finishChargeAttempt = internalMutation({
  args: { chargeId: v.id("usageCharges"), token: v.string() },
  handler: async (ctx, { chargeId, token }) => {
    const charge = await ctx.db.get(chargeId);
    if (!charge || !ownsChargeAttempt(charge, token, true)) return;
    await ctx.db.patch(chargeId, {
      activeAttemptToken: undefined,
      activeAttemptUntil: charge.status === "pending" && charge.extraPortion !== undefined ? 0 : undefined,
    });
  },
});

export const markHoldSettled = internalMutation({
  args: { chargeId: v.id("usageCharges"), token: v.string(), heldCharge: v.number() },
  handler: async (ctx, { chargeId, token, heldCharge }) => {
    const charge = await ctx.db.get(chargeId);
    if (!charge || !ownsChargeAttempt(charge, token)) throw new Error("Billing attempt expired.");
    await ctx.db.patch(chargeId, { heldCharge });
  },
});

export const chargeReceipt = internalQuery({
  args: { chargeId: v.id("usageCharges") },
  handler: async (ctx, { chargeId }) => await ctx.db.get(chargeId),
});

/**
 * Save how much of a charge comes out of extra usage, before it is first sent.
 * By the next send the plan can hold less, because the first one took its part,
 * and splitting the charge again would take that part twice. Two sends can
 * overlap, so the first save wins: each asks for the split this returns.
 */
export const saveExtraPortion = internalMutation({
  args: {
    chargeId: v.id("usageCharges"),
    includedPortion: v.number(),
    extraPortion: v.number(),
    token: v.string(),
  },
  handler: async (ctx, { chargeId, token, ...split }) => {
    const charge = await ctx.db.get(chargeId);
    if (!charge) throw new Error("This charge is not on the books.");
    if (!ownsChargeAttempt(charge, token)) {
      throw new Error("Billing attempt expired.");
    }
    if (charge.extraPortion !== undefined) return {
      extraPortion: charge.extraPortion,
      includedPortion: charge.includedPortion ?? charge.amount - charge.extraPortion,
    };
    await ctx.db.patch(chargeId, split);
    return split;
  },
});

/** Autumn took the charge. Record the split so the usage tab can show it. */
export const markChargeSettled = internalMutation({
  args: {
    chargeId: v.id("usageCharges"),
    extraPortion: v.optional(v.number()),
    includedPortion: v.optional(v.number()),
    freeUnits: v.optional(v.number()),
    token: v.string(),
  },
  handler: async (ctx, { chargeId, extraPortion = 0, includedPortion = 0, freeUnits = 0, token }) => {
    const charge = await ctx.db.get(chargeId);
    if (!charge || charge.status !== "pending" || !ownsChargeAttempt(charge, token)) return;

    await ctx.db.patch(chargeId, {
      status: "settled",
      settledAt: Date.now(),
      attempts: charge.attempts + 1,
      activeAttemptToken: undefined,
      activeAttemptUntil: undefined,
    });

    if (charge.assistantId && (extraPortion > 0 || includedPortion > 0 || freeUnits > 0)) {
      const assistant = await ctx.db.get(charge.assistantId);
      if (assistant && isUsageAttempt(assistant, charge.assistantAttempt)) {
        await ctx.db.patch(charge.assistantId, {
          ...(extraPortion > 0 && { extraUsageCost: (assistant.extraUsageCost ?? 0) + extraPortion }),
          ...(includedPortion > 0 && { includedUsageCost: (assistant.includedUsageCost ?? 0) + includedPortion }),
          ...(freeUnits > 0 && { freeUsageUnits: (assistant.freeUsageUnits ?? 0) + freeUnits }),
        });
      }
    }
  },
});

/**
 * Autumn didn't take it. Back off and let the sweeper try again — until the
 * attempts run out or the charge outlives its key, at which point the row is
 * parked as `failed` and shouted about, because that's revenue nobody is going
 * to collect by accident.
 */
export const markChargeAttemptFailed = internalMutation({
  args: { chargeId: v.id("usageCharges"), error: v.string(), token: v.optional(v.string()) },
  handler: async (ctx, { chargeId, error, token }) => {
    const charge = await ctx.db.get(chargeId);
    if (!charge || charge.status !== "pending") return;
    if (token
      ? !ownsChargeAttempt(charge, token, true)
      : !outlivedItsKey(charge)) return;

    const attempts = charge.attempts + 1;
    const exhausted = attempts >= MAX_ATTEMPTS || outlivedItsKey(charge);
    const backoff =
      RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)];

    await ctx.db.patch(chargeId, {
      attempts,
      lastError: error.slice(0, 500),
      status: exhausted ? "failed" : "pending",
      nextAttemptAt: Date.now() + backoff,
      ...(exhausted ? { activeAttemptToken: undefined, activeAttemptUntil: undefined } : {}),
    });

    if (exhausted) {
      console.error("usage_charge_abandoned", {
        chargeId,
        customerId: charge.customerId,
        feature: charge.feature,
        amount: charge.amount,
        source: charge.source,
        attempts,
        error,
      });
    }
  },
});

/**
 * Drop settled rows once they're old enough to stop being useful. A settled
 * charge is a receipt, and there's one per message — worth keeping while a
 * billing question is still live, not worth keeping forever. Pending and
 * failed rows are never purged: those are the ones somebody still has to
 * answer for.
 */
export const purgeSettledCharges = internalMutation({
  args: { before: v.number(), limit: v.number() },
  handler: async (ctx, { before, limit }) => {
    // `nextAttemptAt` is stamped on insert and on every attempt, so for a
    // settled row it's when the charge was last touched — exactly the age we
    // want, on an index that already exists.
    const stale = await ctx.db
      .query("usageCharges")
      .withIndex("by_status_and_next_attempt", (q) =>
        q.eq("status", "settled").lte("nextAttemptAt", before),
      )
      .take(limit);
    for (const charge of stale) await ctx.db.delete(charge._id);
    return stale.length;
  },
});

/** Pending charges the sweeper may retry now, oldest deadline first. */
export const dueCharges = internalQuery({
  args: { now: v.number(), limit: v.number() },
  handler: async (ctx, { now, limit }) =>
    await ctx.db
      .query("usageCharges")
      .withIndex("by_status_and_next_attempt", (q) =>
        q.eq("status", "pending").lte("nextAttemptAt", now),
      )
      .take(limit),
});

// --- Settling ----------------------------------------------------------------

type PendingCharge = {
  _id: Id<"usageCharges">;
  customerId: string;
  idempotencyKey: string;
  feature: UsageChargeFeature;
  amount: number;
  source: string;
};

async function readAvailableSplit(autumn: Autumn, customerId: string, amount: number) {
  const { data, error, statusCode } = await autumn.customers.get(customerId);
  if (error || !data || statusCode !== 200) throw new Error("Autumn could not confirm the remaining balances.");
  const forFeature = (id: string, limit: number) => {
    const feature = data.features?.[id];
    return feature?.unlimited ? limit : Math.min(limit, Math.max(0, feature?.balance ?? 0));
  };
  const includedPortion = forFeature(USAGE_FEATURE_ID, amount);
  return { includedPortion, extraPortion: forFeature(EXTRA_USAGE_FEATURE_ID, amount - includedPortion) };
}

/**
 * Report one charge to Autumn and mark the row. Returns what came out of extra
 * usage, or null while the charge is still waiting.
 */
async function settleCharge(
  ctx: ActionCtx,
  autumn: Autumn,
  charge: PendingCharge,
  waitForLease = false,
): Promise<number | null> {
  const token = crypto.randomUUID();
  const claim = () => ctx.runMutation(internal.usageLedger.claimCharge, {
    chargeId: charge._id,
    token,
    expiresAt: Date.now() + SETTLE_TIMEOUT_MS,
  });
  let result = await claim();
  if (waitForLease) {
    for (const delay of CLAIM_DELAYS_MS) {
      if (result.kind !== "busy") break;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      result = await claim();
    }
  }
  if (result.kind !== "claimed") return null;
  const claimed = result.charge;
  const expiresAt = result.expiresAt;
  let expired = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const ensureCurrent = () => {
    if (expired || Date.now() >= expiresAt) throw new Error("Billing attempt expired.");
  };
  try {
    const settle = async () => {
      const { customerId, idempotencyKey, feature, amount, balanceHold } = claimed;
      let heldCharge = claimed.heldCharge;
      if (balanceHold && heldCharge === undefined) {
        const key = process.env.AUTUMN_SECRET_KEY;
        if (!key) throw new Error("Billing isn't configured.");
        heldCharge = await settleBalanceHold(key, customerId, balanceHold, amount);
        ensureCurrent();
        await ctx.runMutation(internal.usageLedger.markHoldSettled, { chargeId: charge._id, token, heldCharge });
      }
      const remainder = amount - (heldCharge ?? 0);
      const heldIncluded = balanceHold?.pool === AI_COST_FEATURE_ID ? heldCharge ?? 0 : 0;
      const heldExtra = balanceHold?.pool === EXTRA_USAGE_FEATURE_ID ? heldCharge ?? 0 : 0;
      if (!(remainder > 0)) {
        return {
          extraPortion: heldExtra,
          includedPortion: heldIncluded,
          freeUnits: balanceHold?.pool === FREE_MESSAGES_FEATURE_ID ? heldCharge ?? 0 : 0,
        };
      }
      const track = async (featureId: string, value: number, key: string) => {
        ensureCurrent();
        const { data, error, statusCode } = await autumn.track({
          customer_id: customerId,
          feature_id: featureId,
          value,
          idempotency_key: key,
        });
        if (statusCode === 409 && error?.code === "duplicate_idempotency_key") return;
        if (statusCode !== 200 || error || data?.code !== "event_received") {
          throw new Error(`Autumn did not confirm the ${featureId} charge (${statusCode ?? "no status"}).`);
        }
      };
      if (feature === FREE_MESSAGES_FEATURE_ID) {
        if (!balanceHold) await track(feature, remainder, idempotencyKey);
        return { extraPortion: 0, includedPortion: 0, freeUnits: balanceHold ? heldCharge ?? 0 : amount };
      }
      const savedExtra = claimed.extraPortion;
      let extraPortion: number;
      let includedPortion: number;
      if (savedExtra === undefined) {
        const proposedSplit = await readAvailableSplit(autumn, customerId, remainder);
        ensureCurrent();
        ({ includedPortion, extraPortion } = await ctx.runMutation(internal.usageLedger.saveExtraPortion, {
          chargeId: charge._id,
          ...proposedSplit,
          token,
        }));
      } else {
        extraPortion = savedExtra;
        includedPortion = claimed.includedPortion ?? remainder - savedExtra;
      }
      if (includedPortion > 0) await track(feature, includedPortion, `${idempotencyKey}:usage`);
      if (extraPortion > 0) await track(EXTRA_USAGE_FEATURE_ID, extraPortion, `${idempotencyKey}:extra`);
      return { extraPortion: heldExtra + extraPortion, includedPortion: heldIncluded + includedPortion, freeUnits: 0 };
    };

    const settled = await Promise.race([
      settle(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(
          () => {
            expired = true;
            reject(new Error(`Autumn did not answer in ${SETTLE_TIMEOUT_MS}ms`));
          },
          SETTLE_TIMEOUT_MS,
        );
      }),
    ]);

    ensureCurrent();
    await ctx.runMutation(internal.usageLedger.markChargeSettled, {
      chargeId: charge._id,
      ...settled,
      token,
    });
    return settled.extraPortion;
  } catch (error) {
    if (!expired && Date.now() >= expiresAt) return null;
    const message = error instanceof Error ? error.message : String(error);
    console.warn("usage_charge_deferred", {
      chargeId: charge._id,
      customerId: charge.customerId,
      feature: charge.feature,
      amount: charge.amount,
      source: charge.source,
      error: message,
    });
    await ctx.runMutation(internal.usageLedger.markChargeAttemptFailed, {
      chargeId: charge._id,
      error: message,
      token,
    });
    return null;
  } finally {
    clearTimeout(deadline);
    await ctx.runMutation(internal.usageLedger.finishChargeAttempt, {
      chargeId: charge._id,
      token,
    }).catch(() => console.warn("billing_charge_lease_release_deferred"));
  }
}

type UsageCharge = {
  customerId: string;
  workspaceId?: Id<"workspaces">;
  /** Stable per logical charge — this is what Autumn dedupes on. */
  idempotencyKey: string;
  feature: UsageChargeFeature;
  /** USD to deduct (multiplier already applied), or messages to count. */
  amount: number;
  /** Where the charge came from, for reading the ledger back later. */
  source: string;
  assistantId?: Id<"messages">;
  assistantAttempt?: UsageAssistantAttempt;
  /** Raw provider cost to show on that message, before any multiplier. */
  messageCost?: number;
  balanceHold?: BalanceHold;
  scaleUsage?: boolean;
};

/**
 * Put a charge on the books without sending it. From here on it can only be
 * late: the sweeper sends it if its caller never does. Returns the charge to
 * hand to `sendCharge`, or null when there is nothing to send. Never throws.
 */
export async function recordCharge(
  ctx: ActionCtx,
  args: UsageCharge,
): Promise<PendingCharge | null> {
  // Without billing there's no one to send a deduction to, so the charge
  // opens at zero: born settled, it still writes the turn's cost onto the
  // message and never leaves the sweeper a row it can't do anything with.
  const amount = process.env.AUTUMN_SECRET_KEY ? args.amount : 0;
  const balanceHold = process.env.AUTUMN_SECRET_KEY ? args.balanceHold : undefined;
  if (!(amount > 0) && !(args.messageCost && args.messageCost > 0) && !balanceHold) return null;

  try {
    const chargeId = await retryTransient(() =>
      ctx.runMutation(internal.usageLedger.openCharge, {
        customerId: args.customerId,
        workspaceId: args.workspaceId,
        idempotencyKey: args.idempotencyKey,
        feature: args.feature,
        amount,
        source: args.source,
        ...(args.assistantId ? { assistantId: args.assistantId } : {}),
        ...(args.assistantAttempt ? { assistantAttempt: args.assistantAttempt } : {}),
        ...(args.messageCost ? { messageCost: args.messageCost } : {}),
        ...(balanceHold ? { balanceHold } : {}),
        ...(args.scaleUsage ? { scaleUsage: true } : {}),
      }),
    );
    // Already settled, or nothing to report to Autumn (a $0 charge that only
    // existed to write the cost onto the message).
    if (!chargeId || (!(amount > 0) && !balanceHold)) return null;

    return {
      _id: chargeId,
      customerId: args.customerId,
      idempotencyKey: args.idempotencyKey,
      feature: args.feature,
      amount,
      source: args.source,
    };
  } catch (error) {
    // Opening the row is the one step with nothing behind it, so say so loudly
    // rather than swallowing a charge that was never written down.
    console.error("usage_charge_not_recorded", {
      customerId: args.customerId,
      idempotencyKey: args.idempotencyKey,
      amount: args.amount,
      source: args.source,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Send a charge that is on the books to Autumn. Refused or cut off, it stays
 * there and the sweeper sends it again under the same key. Returns what came
 * out of extra usage, 0 while the charge is still waiting. Never throws.
 */
export async function sendCharge(
  ctx: ActionCtx,
  charge: PendingCharge,
): Promise<number> {
  const autumn = autumnClient();
  if (!autumn) return 0;

  try {
    return (await settleCharge(ctx, autumn, charge, true)) ?? 0;
  } catch (error) {
    // Autumn was asked, but the row couldn't be marked. It is still pending.
    console.error("usage_charge_not_marked", {
      chargeId: charge._id,
      customerId: charge.customerId,
      source: charge.source,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}

/**
 * Bill a customer, durably. Call this instead of touching Autumn directly:
 * whatever happens to the request, the charge is on the books and will be
 * retried until it lands. Returns what came out of extra usage, 0 while the
 * charge is still waiting. Never throws — a billing problem must never be the
 * reason a user's reply fails.
 */
export async function chargeUsage(
  ctx: ActionCtx,
  args: UsageCharge,
): Promise<number> {
  const charge = await recordCharge(ctx, args);
  return charge ? await sendCharge(ctx, charge) : 0;
}

/**
 * Retry everything Autumn hasn't confirmed yet. Runs every minute; a no-op —
 * one indexed read — when the ledger is clean, which is nearly always.
 */
export const sweepPendingCharges = internalAction({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    await ctx.runMutation(internal.usageLedger.purgeSettledCharges, {
      before: now - RECEIPT_RETENTION_MS,
      limit: SWEEP_BATCH,
    });

    const due = await ctx.runQuery(internal.usageLedger.dueCharges, {
      now,
      limit: SWEEP_BATCH,
    });
    if (due.length === 0) return;

    const autumn = autumnClient();
    if (!autumn) return;

    let settled = 0;
    for (const charge of due) {
      if (outlivedItsKey(charge)) {
        await ctx.runMutation(internal.usageLedger.markChargeAttemptFailed, {
          chargeId: charge._id,
          error: "Too old to send: Autumn may have it and no longer know its key.",
        });
        continue;
      }
      if ((await settleCharge(ctx, autumn, charge)) !== null) settled += 1;
    }

    console.warn("usage_charge_sweep", {
      due: due.length,
      settled,
      deferred: due.length - settled,
    });
    await captureServerEvent({
      event: "usage_charge_sweep",
      distinctId: "system",
      properties: {
        due: due.length,
        settled,
        deferred: due.length - settled,
      },
    });
  },
});
