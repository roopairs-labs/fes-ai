import { defineTable } from "convex/server";
import { v } from "convex/values";

export const freeTierTables = {
  /* Free-tier message counters, one row per (UTC day, counter). `counter`
     is "user:<userId>" for one user's count, "global" for the whole
     deployment's, or "returned:<userId>" for how many messages that user
     got back from failed replies. Old days are pruned daily
     (freeTier/usage.ts). */
  freeUsageDaily: defineTable({
    day: v.string(),
    /* Also "voice:<userId>" and "summary:<userId>": that user's recordings
       and chat summaries (freeTier/jobs.ts). */
    counter: v.string(),
    count: v.number(),
  }).index("by_day_and_counter", ["day", "counter"]),

  /* One row per free message a reply took, so a reply that fails can give
     back exactly that message. `streamId` is one run of a reply: a retry
     gets a new stream and takes a message of its own. Pruned with the
     counters. */
  freeMessageClaims: defineTable({
    streamId: v.string(),
    userId: v.string(),
    day: v.string(),
  })
    .index("by_streamId", ["streamId"])
    .index("by_day", ["day"]),
};
