import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx } from "../_generated/server";
import type { LocatorDeps } from "./locator";
import {
  LOCATOR_CACHE_MAX_BYTES,
  LOCATOR_CACHE_TTL_MS,
  LOCATOR_HOST_INTERVAL_MS,
  LOCATOR_MAX_HOST_INTERVAL_MS,
} from "./locatorConfig";

/* Storage for manufacturer_locator: a 24 h cache of locator answers, full
   source lists, geocodes, each site's robots.txt and hosts that turned us away,
   plus one request slot per host so every action together stays at one request
   per 2 s per host.
   Only these two tables are written. FES Directory data is never touched. */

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

/** Claims a send to a host now, if max(2 s, intervalMs) has passed since the last claimed
 *  send; returns 0 when claimed, else ms to wait before asking again. Checked at send time
 *  (not reserved ahead), so a slow request never squeezes the next one closer. */
export const claimHostSend = internalMutation({
  args: { host: v.string(), intervalMs: v.optional(v.number()) },
  handler: async (ctx, { host, intervalMs }): Promise<number> => {
    const now = Date.now();
    const gap = Math.min(
      Math.max(intervalMs ?? LOCATOR_HOST_INTERVAL_MS, LOCATOR_HOST_INTERVAL_MS),
      LOCATOR_MAX_HOST_INTERVAL_MS,
    );
    const row = await ctx.db
      .query("connectorHostSlots")
      .withIndex("by_host", (q) => q.eq("host", host))
      .first();
    /* Due when this caller's own gap has passed since the last send (a 10 s Crawl-delay
       counts from the robots.txt fetch too), and never before a slot booked by the older
       reserve-ahead gate (nextAt). */
    const due = Math.max(row?.nextAt ?? 0, row?.lastAt !== undefined ? row.lastAt + gap : 0);
    if (now < due) return due - now;
    if (row) await ctx.db.patch(row._id, { lastAt: now, nextAt: now });
    else await ctx.db.insert("connectorHostSlots", { host, lastAt: now, nextAt: now });
    return 0;
  },
});

/** Single flight for a cache key: true for the first caller (a 60 s lease), false while
 *  someone else holds it. Stored in connectorCache under "lease:" so the sweep clears it. */
export const claimCacheLease = internalMutation({
  args: { key: v.string(), now: v.number() },
  handler: async (ctx, { key, now }): Promise<boolean> => {
    const row = await leaseRow(ctx, key);
    if (row && row.expiresAt > now) return false;
    const expiresAt = now + LEASE_MS;
    if (row) await ctx.db.patch(row._id, { value: "1", fetchedAt: now, expiresAt });
    else await ctx.db.insert("connectorCache", { key: leaseKey(key), value: "1", fetchedAt: now, expiresAt });
    return true;
  },
});

/** Gives a lease back when its load failed or was stopped, so the next caller loads at once
 *  instead of waiting for a value that never comes. */
export const releaseCacheLease = internalMutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const row = await leaseRow(ctx, key);
    if (row) await ctx.db.delete(row._id);
  },
});

/** Longer than LOCATOR_LOOKUP_LIMIT_MS, so the lease a lookup gives back is always its own. */
const LEASE_MS = 60_000;

const leaseKey = (key: string) => `lease:${key}`;

function leaseRow(ctx: MutationCtx, key: string) {
  return ctx.db
    .query("connectorCache")
    .withIndex("by_key", (q) => q.eq("key", leaseKey(key)))
    .first();
}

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
      async claim(key) {
        return ctx.runMutation(internal.fes.locatorStore.claimCacheLease, { key, now: Date.now() });
      },
      async release(key) {
        await ctx.runMutation(internal.fes.locatorStore.releaseCacheLease, { key });
      },
    },
    claimHostSend: (host, intervalMs) =>
      ctx.runMutation(internal.fes.locatorStore.claimHostSend, { host, intervalMs }),
  };
}
