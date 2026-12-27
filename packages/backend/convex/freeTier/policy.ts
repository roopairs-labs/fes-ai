import {
  effectiveModelKeyFor,
  MODEL_IDS,
  type ModelKey,
} from "../inference/modelTiers";
import type { ResolvedModelKey } from "../modelKeys/resolve";

/* The free tier: what a user gets on the deployment's shared OpenRouter key
   (no key of their own in Settings > Models). Every turn runs on one cheap
   chat tier whatever the picker says, and each user adds a fixed number of
   messages per UTC day to the pool their workspace shares, with a global
   ceiling across all free users as the safety net under the OpenRouter key's
   own budget. Users with their own key skip all of this. Pure rules here; the
   counters live in ./usage.ts. */

export const FREE_TIER_ENV = {
  model: "FES_FREE_MODEL",
  dailyLimit: "FES_FREE_DAILY_LIMIT",
  globalDailyLimit: "FES_FREE_GLOBAL_DAILY_LIMIT",
} as const;

/* Chat tiers the free tier may run on. Auto is a router that can land on
   any model, and Image paints, so neither is a sane forced default. */
const FREE_MODEL_CHOICES = ["Fast", "Basic", "Max"] as const;
export type FreeModelKey = (typeof FREE_MODEL_CHOICES)[number];

/** The Fast tier, openai/gpt-5.4-nano: the cheapest chat model we run. */
export const DEFAULT_FREE_MODEL_KEY: FreeModelKey = "Fast";
export const DEFAULT_FREE_DAILY_LIMIT = 30;
export const DEFAULT_FREE_GLOBAL_DAILY_LIMIT = 2000;

export type FreeTierConfig = {
  modelKey: FreeModelKey;
  dailyLimit: number;
  globalDailyLimit: number;
};

type Env = Record<string, string | undefined>;

/** A tier key (any case) or that tier's default OpenRouter slug. Anything
 *  else falls back to the default so a typo can't open up a pricey model. */
export function parseFreeModel(raw: string | undefined): FreeModelKey {
  const value = raw?.trim().toLowerCase();
  if (!value) return DEFAULT_FREE_MODEL_KEY;
  const match = FREE_MODEL_CHOICES.find(
    (key) => key.toLowerCase() === value || MODEL_IDS[key] === value,
  );
  if (!match) {
    console.warn("free_model_unknown", { value: raw });
    return DEFAULT_FREE_MODEL_KEY;
  }
  return match;
}

/** A whole number of messages, zero included (zero closes the free tier). */
function parseLimit(raw: string | undefined, fallback: number): number {
  const value = raw?.trim();
  if (!value || !/^\d+$/.test(value)) return fallback;
  return Number(value);
}

export function readFreeTierConfig(env: Env = process.env): FreeTierConfig {
  return {
    modelKey: parseFreeModel(env[FREE_TIER_ENV.model]),
    dailyLimit: parseLimit(
      env[FREE_TIER_ENV.dailyLimit],
      DEFAULT_FREE_DAILY_LIMIT,
    ),
    globalDailyLimit: parseLimit(
      env[FREE_TIER_ENV.globalDailyLimit],
      DEFAULT_FREE_GLOBAL_DAILY_LIMIT,
    ),
  };
}

/** The counting day, "YYYY-MM-DD" in UTC. Matches OpenRouter's daily key
 *  budget, which also resets at 00:00 UTC. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** When that day ends and the counts start again: the next 00:00 UTC. */
export function utcDayEnd(now: number): number {
  return Date.parse(utcDay(now)) + 24 * 60 * 60 * 1000;
}

/** Whether a turn runs on the free tier: it rides the shared key, and the
 *  user isn't a paying customer. With billing off everyone reads as paid
 *  (UNBILLED_PLAN_STATE), so there the shared key alone decides. */
export function isFreeTierTurn({
  keySource,
  billingOn,
  isPaid,
}: {
  keySource: Extract<ResolvedModelKey, { ok: true }>["source"];
  billingOn: boolean;
  isPaid: boolean;
}): boolean {
  return keySource === "deployment" && (!billingOn || !isPaid);
}

/** What a chat turn runs on. The free tier ignores the picker outright:
 *  its tier, and no catalog model (`wireModel` undefined), so a hand-made
 *  request can't reach anything pricier. Everyone else keeps their pick. */
export function chatTurnModel({
  freeTurn,
  freeModelKey,
  requestedModelKey,
  wireModel,
  isPaid,
}: {
  freeTurn: boolean;
  freeModelKey: FreeModelKey;
  requestedModelKey: ModelKey;
  wireModel: string | undefined;
  isPaid: boolean;
}): { modelKey: ModelKey; wireModel: string | undefined } {
  if (freeTurn) return { modelKey: freeModelKey, wireModel: undefined };
  return {
    modelKey: effectiveModelKeyFor(requestedModelKey, isPaid),
    wireModel,
  };
}

/** The people who share one day's free messages (the active members of a
 *  workspace, or one person without a seat) and what they have used. */
export type FreePool = { members: number; used: number };

/** Every member brings `dailyLimit` messages, and anyone can use any of
 *  them, so a team never gets less than its people would on their own. */
export function poolLimit(dailyLimit: number, members: number): number {
  return dailyLimit * members;
}

/** The messages one member brings to the pool, and how many of those are used. */
export type FreeShare = { userId: string; used: number };

/** Whose share the next message comes out of: the sender's own, and once that
 *  is gone, that of the teammate with the most left. So nobody's share goes
 *  past a day's worth, and when someone leaves, or a team breaks up, what was
 *  used stays used. Call it only while the pool has a message left. */
export function nextShare(
  own: FreeShare,
  teammates: FreeShare[],
  dailyLimit: number,
): FreeShare {
  if (own.used < dailyLimit) return own;
  return teammates.reduce((most, share) => (share.used < most.used ? share : most), own);
}

/** Whose messages ran out: this person's own, the ones they share with their
 *  workspace, or the whole deployment's. */
export type FreeCapReason = "user" | "workspace" | "global";

export type FreeCapDecision = { ok: true } | { ok: false; reason: FreeCapReason };

/** The pool is checked first: it is the one its people can plan around, and
 *  both reset at the same moment. */
export function decideFreeCap({
  pool,
  globalUsed,
  dailyLimit,
  globalDailyLimit,
}: {
  pool: FreePool;
  globalUsed: number;
  dailyLimit: number;
  globalDailyLimit: number;
}): FreeCapDecision {
  if (pool.used >= poolLimit(dailyLimit, pool.members)) {
    return { ok: false, reason: pool.members > 1 ? "workspace" : "user" };
  }
  if (globalUsed >= globalDailyLimit) return { ok: false, reason: "global" };
  return { ok: true };
}

/* Smuggled through an errored assistant message's content like the other
   sentinels (modelKeys/resolve.ts). The web app (lib/messages.ts) reads it
   and says when the count resets, with a button to Settings > Models. */
export const FREE_CAP_SENTINEL_PREFIX = "__FREE_CAP__:";

export function freeCapSentinel(reason: FreeCapReason): string {
  return `${FREE_CAP_SENTINEL_PREFIX}${reason}`;
}
