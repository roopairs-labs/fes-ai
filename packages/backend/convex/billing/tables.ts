import { defineTable } from "convex/server";
import { v } from "convex/values";

export const balanceHoldValidator = v.object({
  lockId: v.string(),
  expiresAt: v.number(),
  leaseToken: v.string(),
});

export const billingTables = {
  billingLeases: defineTable({
    customerId: v.string(),
    token: v.string(),
    expiresAt: v.number(),
    chargeId: v.optional(v.id("usageCharges")),
  })
    .index("by_customerId", ["customerId"])
    .index("by_expiresAt", ["expiresAt"]),
};
