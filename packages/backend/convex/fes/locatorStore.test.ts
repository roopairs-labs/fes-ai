/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import { LOCATOR_CACHE_MAX_BYTES, LOCATOR_CACHE_TTL_MS } from "./locatorConfig";

const modules = import.meta.glob("/convex/**/*.ts");

describe("manufacturer locator cache", () => {
  test("a value reads back until it is 24 h old", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.fes.locatorStore.setCache, { key: "k", value: '{"a":1}', now: 1_000 });
    expect(await t.query(internal.fes.locatorStore.getCache, { key: "k", now: 1_000 })).toBe('{"a":1}');
    expect(
      await t.query(internal.fes.locatorStore.getCache, { key: "k", now: 1_000 + LOCATOR_CACHE_TTL_MS - 1 }),
    ).toBe('{"a":1}');
    expect(
      await t.query(internal.fes.locatorStore.getCache, { key: "k", now: 1_000 + LOCATOR_CACHE_TTL_MS }),
    ).toBeNull();
  });

  test("writing a key again replaces it instead of adding a row", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.fes.locatorStore.setCache, { key: "k", value: "1", now: 0 });
    await t.mutation(internal.fes.locatorStore.setCache, { key: "k", value: "2", now: 5 });
    const rows = await t.run((ctx) => ctx.db.query("connectorCache").collect());
    expect(rows.map((r) => [r.value, r.fetchedAt])).toEqual([["2", 5]]);
  });

  test("values too big for a document are skipped, not thrown", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.fes.locatorStore.setCache, {
      key: "big",
      value: "x".repeat(LOCATOR_CACHE_MAX_BYTES + 1),
      now: 0,
    });
    expect(await t.query(internal.fes.locatorStore.getCache, { key: "big", now: 0 })).toBeNull();
  });
});

describe("host gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  test("a send is claimed only once the host's gap has passed; other hosts are not held up", async () => {
    const t = convexTest(schema, modules);
    const claim = (host: string, intervalMs?: number) =>
      t.mutation(internal.fes.locatorStore.claimHostSend, { host, ...(intervalMs ? { intervalMs } : {}) });
    expect(await claim("www.truemfg.com")).toBe(0);
    // Not reserved ahead: a second caller is told to wait, and nothing is booked for it
    // (a reserve-ahead gate would answer 4 s). convex-test 0.0.63+ pins Date.now() at or
    // after the last commit's timestamp, so the wait can come back a few ms short of 2 s.
    const waitIsAboutOneGap = (ms: number) => ms > 2_000 - 50 && ms <= 2_000;
    expect(waitIsAboutOneGap(await claim("www.truemfg.com"))).toBe(true);
    expect(waitIsAboutOneGap(await claim("www.truemfg.com"))).toBe(true);
    expect(await claim("cfesa.com")).toBe(0);
    vi.advanceTimersByTime(2_000);
    expect(await claim("www.truemfg.com")).toBe(0);
  });

  test("a robots.txt Crawl-delay of 10 s holds across callers", async () => {
    const t = convexTest(schema, modules);
    const claim = () => t.mutation(internal.fes.locatorStore.claimHostSend, { host: "slow", intervalMs: 10_000 });
    expect(await claim()).toBe(0);
    vi.advanceTimersByTime(4_000);
    expect(await claim()).toBe(6_000);
    vi.advanceTimersByTime(6_000);
    expect(await claim()).toBe(0);
  });

  test("a caller cannot ask for less than 2 s", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.fes.locatorStore.claimHostSend, { host: "h", intervalMs: 10 });
    expect(await t.mutation(internal.fes.locatorStore.claimHostSend, { host: "h" })).toBe(2_000);
  });

  test("a cache lease goes to the first caller until it expires", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const lease = (at: number) => t.mutation(internal.fes.locatorStore.claimCacheLease, { key: "k", now: at });
    expect(await lease(now)).toBe(true);
    expect(await lease(now + 1_000)).toBe(false);
    expect(await lease(now + 61_000)).toBe(true);
  });
});

describe("sweep", () => {
  test("expired rows go, fresh rows stay", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.mutation(internal.fes.locatorStore.setCache, { key: "old", value: "1", now: now - LOCATOR_CACHE_TTL_MS - 1 });
    await t.mutation(internal.fes.locatorStore.setCache, { key: "new", value: "2", now });
    await t.mutation(internal.fes.locatorStore.sweepCache, {});
    const keys = await t.run(async (ctx) => (await ctx.db.query("connectorCache").collect()).map((r) => r.key));
    expect(keys).toEqual(["new"]);
  });
});
