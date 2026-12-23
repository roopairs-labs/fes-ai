import { defineTable } from "convex/server";
import { v } from "convex/values";

export const freeTierTables = {
  /* Free-tier message counters, one row per (UTC day, counter). `counter`
     is "user:<userId>" for one user's count or "global" for the whole
     deployment's. Old days are pruned daily (freeTier/usage.ts). */
  freeUsageDaily: defineTable({
    day: v.string(),
    counter: v.string(),
    count: v.number(),
  }).index("by_day_and_counter", ["day", "counter"]),
};
