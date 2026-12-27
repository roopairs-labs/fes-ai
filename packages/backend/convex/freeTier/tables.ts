import { defineTable } from "convex/server";
import { v } from "convex/values";

export const freeTierTables = {
  /* Free-tier message counters, one row per (UTC day, counter). `counter`
     is "user:<userId>" for how many of the messages that user brings are
     used, by them or by a teammate, "global" for the whole deployment's
     count, or "returned:<userId>" for how many of that user's came back from
     failed replies. Old days are pruned daily (freeTier/usage.ts). */
  freeUsageDaily: defineTable({
    day: v.string(),
    /* Also "voice:<userId>", "summary:<userId>" and "title:<userId>": that
       user's recordings, chat summaries and chat titles (freeTier/jobs.ts).
       "returned:summary:<userId>" is for summaries that failed. */
    counter: v.string(),
    count: v.number(),
  }).index("by_day_and_counter", ["day", "counter"]),

  /* One row per free message a reply took, so a reply that fails can give
     back exactly that message. `streamId` is one run of a reply: a retry
     gets a new stream and takes a message of its own. `userId` is whose
     messages it came out of, not always who sent it. Pruned with the
     counters. */
  freeMessageClaims: defineTable({
    streamId: v.string(),
    userId: v.string(),
    day: v.string(),
  })
    .index("by_streamId", ["streamId"])
    .index("by_day", ["day"]),
};
