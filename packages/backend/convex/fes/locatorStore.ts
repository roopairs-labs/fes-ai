import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, internalQuery, type ActionCtx } from "../_generated/server";
import type { LocatorDeps } from "./locator";
import {
  LOCATOR_CACHE_MAX_BYTES,
  LOCATOR_CACHE_TTL_MS,
  LOCATOR_HOST_INTERVAL_MS,
} from "./locatorConfig";

/* Storage for manufacturer_locator: a 24 h cache of locator answers, full
   source lists and geocodes, plus one request slot per host so every action
   together stays at one request per 2 s per host. Only these two tables are
   written. FES Directory data is never touched. */

export const getCache = internalQuery({
  args: { key: v.string(), now: v.number() },
  handler: async (ctx, { key, now }): Promise<string | null> => {
    const row = await ctx.db
      .query("connectorCache")
      .withIndex("by_key", (q) => q.eq("key", key))
      .first();
    return row && row.expiresAt > now ? row.value : null;
  },
});

export const setCache = internalMutation({
  args: { key: v.string(), value: v.string(), now: v.number() },
  handler: async (ctx, { key, value, now }) => {
    if (value.length > LOCATOR_CACHE_MAX_BYTES) return;
    const expiresAt = now + LOCATOR_CACHE_TTL_MS;
    const row = await ctx.db
      .query("connectorCache")
      .withIndex("by_key", (q) => q.eq("key", key))
      .first();
    if (row) {
      await ctx.db.patch(row._id, { value, fetchedAt: now, expiresAt });
      return;
    }
    await ctx.db.insert("connectorCache", { key, value, fetchedAt: now, expiresAt });
  },
});

/** Claims the next slot for a host and returns how many ms to wait before sending. */
export const reserveHostSlot = internalMutation({
  args: { host: v.string(), intervalMs: v.optional(v.number()) },
  handler: async (ctx, { host, intervalMs }): Promise<number> => {
    const now = Date.now();
    const gap = Math.max(intervalMs ?? LOCATOR_HOST_INTERVAL_MS, LOCATOR_HOST_INTERVAL_MS);
    const row = await ctx.db
      .query("connectorHostSlots")
      .withIndex("by_host", (q) => q.eq("host", host))
      .first();
    const start = Math.max(now, row?.nextAt ?? 0);
    if (row) await ctx.db.patch(row._id, { nextAt: start + gap });
    else await ctx.db.insert("connectorHostSlots", { host, nextAt: start + gap });
    return start - now;
  },
});

/** Daily cleanup of expired cache rows, in batches. */
export const sweepCache = internalMutation({
  args: {},
  handler: async (ctx) => {
    const expired = await ctx.db
      .query("connectorCache")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", Date.now()))
      .take(200);
    for (const row of expired) await ctx.db.delete(row._id);
    if (expired.length === 200) {
      await ctx.scheduler.runAfter(0, internal.fes.locatorStore.sweepCache, {});
    }
  },
});

/** The tool's storage and host gate, backed by the tables above. */
export function convexLocatorDeps(ctx: Pick<ActionCtx, "runQuery" | "runMutation">): LocatorDeps {
  return {
    store: {
      async get(key) {
        const raw = await ctx.runQuery(internal.fes.locatorStore.getCache, {
          key,
          now: Date.now(),
        });
        return raw === null ? undefined : JSON.parse(raw);
      },
      async set(key, value) {
        await ctx.runMutation(internal.fes.locatorStore.setCache, {
          key,
          value: JSON.stringify(value),
          now: Date.now(),
        });
      },
    },
    reserveHostSlot: (host) =>
      ctx.runMutation(internal.fes.locatorStore.reserveHostSlot, { host }),
  };
}
