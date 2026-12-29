import { defineTable } from "convex/server";
import { v, type Infer } from "convex/values";

import { modelKeyProvider, modelKeyStatus } from "../modelKeys/tables";

/* A workspace's own model key. One row per workspace and provider. The
   cipher is bound to that pair (vault.ts), so a copied row does not open
   anywhere else. Who added it stays on the row after they leave. */

export const workspaceModelKeyTables = {
  workspaceModelKeys: defineTable({
    workspaceId: v.id("workspaces"),
    provider: modelKeyProvider,
    keyCipher: v.string(),
    last4: v.string(),
    status: modelKeyStatus,
    verifiedAt: v.optional(v.number()),
    addedByUserId: v.string(),
    addedByName: v.optional(v.string()),
    addedAt: v.number(),
  }).index("by_workspaceId_and_provider", ["workspaceId", "provider"]),

  /** How many times this workspace has removed a key. Stays after the key
   *  row is gone, so a save that started earlier cannot fill the gap. */
  workspaceKeyRemovals: defineTable({
    workspaceId: v.id("workspaces"),
    generation: v.number(),
  }).index("by_workspaceId", ["workspaceId"]),
};

/** What an owner or admin may see. Never the key. */
export const adminKeyView = v.object({
  provider: modelKeyProvider,
  last4: v.string(),
  status: modelKeyStatus,
  verifiedAt: v.optional(v.number()),
  addedByUserId: v.string(),
  addedByName: v.optional(v.string()),
  addedAt: v.number(),
});
export type AdminKeyView = Infer<typeof adminKeyView>;

/** What a member may see: that a key exists, and who added it. */
export const memberKeyView = v.object({
  addedByUserId: v.string(),
  addedByName: v.optional(v.string()),
  addedAt: v.number(),
});
export type MemberKeyView = Infer<typeof memberKeyView>;

export const companyKeySettings = v.union(
  v.null(),
  v.object({
    role: v.literal("member"),
    key: v.union(memberKeyView, v.null()),
  }),
  v.object({
    role: v.union(v.literal("admin"), v.literal("owner")),
    canStore: v.boolean(),
    key: v.union(adminKeyView, v.null()),
  }),
);
export type CompanyKeySettings = Infer<typeof companyKeySettings>;

/** The company key a reply was sent to run on. Null is an explicit no,
 *  including Use FES AI, and a later resolve must not choose a company key.
 *  Absent on rows from before this field, which still resolve now. */
export const companyKeyFunding = v.union(
  v.null(),
  v.object({
    workspaceId: v.id("workspaces"),
    keyId: v.id("workspaceModelKeys"),
  }),
);
export type CompanyKeyFunding = Infer<typeof companyKeyFunding>;
