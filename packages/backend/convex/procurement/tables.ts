import { defineTable } from "convex/server";
import { v } from "convex/values";

export const orderStatus = v.union(
  v.literal("requested"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("cancelled"),
  v.literal("ordered"),
  v.literal("shipped"),
  v.literal("delivered"),
  v.literal("lost"),
  v.literal("refunded"),
);

/** What a person fills in to ask for something. */
export const askedFields = {
  url: v.string(),
  title: v.string(),
  quantity: v.number(),
  maxCents: v.number(),
  shipTo: v.string(),
  po: v.optional(v.string()),
};
export const requestFields = {
  workspaceId: v.id("workspaces"),
  requestKey: v.string(),
  ...askedFields,
};
export const receiptFields = {
  orderNumber: v.optional(v.string()),
  totalCents: v.optional(v.number()),
  carrier: v.optional(v.string()),
  trackingNumber: v.optional(v.string()),
};
const correctedText = v.optional(v.object({ from: v.string(), to: v.string() }));
/** What a correction changes, each value next to the one it replaces. */
export const corrections = v.object({
  orderNumber: correctedText,
  totalCents: v.optional(v.object({ from: v.number(), to: v.number() })),
  carrier: correctedText,
  trackingNumber: correctedText,
});
/** Where a bought order ended up, or that it's still on its way. */
export const orderOutcome = v.union(
  v.literal("in_progress"),
  v.literal("delivered"),
  v.literal("cancelled"),
  v.literal("lost"),
  v.literal("refunded"),
);
export const transitionEvent = v.union(
  v.literal("approve"),
  v.literal("decline"),
  v.literal("cancel"),
  v.literal("record"),
  v.literal("ship"),
  v.literal("deliver"),
);
export const procurementTables = {
  storeSearchQuota: defineTable({
    userId: v.string(),
    start: v.number(),
    count: v.number(),
  }).index("by_userId", ["userId"]),
  purchaseOrders: defineTable({
    ...requestFields,
    ...receiptFields,
    requestedBy: v.string(),
    requesterName: v.string(),
    buyerId: v.optional(v.string()),
    status: orderStatus,
    history: v.array(v.object({
      at: v.number(), by: v.string(), status: orderStatus,
      // Missing on entries saved before Dec 27, 2026.
      byUserId: v.optional(v.string()),
      reconciled: v.optional(v.boolean()),
      reconciledBy: v.optional(v.string()),
      corrected: v.optional(corrections),
    })),
  })
    .index("by_workspaceId", ["workspaceId"])
    .index("by_workspaceId_and_status", ["workspaceId", "status"])
    .index("by_workspaceId_and_requestedBy_and_requestKey", [
      "workspaceId",
      "requestedBy",
      "requestKey",
    ]),
};
