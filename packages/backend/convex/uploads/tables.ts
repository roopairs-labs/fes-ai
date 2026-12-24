import { defineTable } from "convex/server";
import { v } from "convex/values";

/* Who uploaded a stored file. Convex upload URLs carry no owner, so the
   first signed-in use of a fresh file claims it (uploads/ownership.ts) and
   every later use must come from the same person. New table: existing rows
   elsewhere are untouched. */
export const uploadTables = {
  uploads: defineTable({
    storageId: v.id("_storage"),
    userId: v.string(),
    claimedAt: v.number(),
  }).index("by_storage", ["storageId"]),
};
