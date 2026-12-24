import { defineTable } from "convex/server";
import { v } from "convex/values";

/* Who uploaded a stored file, recorded by the server in the request that
   stored it (uploads/ownership.ts). New tables: existing rows elsewhere are
   untouched. */
export const uploadTables = {
  uploads: defineTable({
    storageId: v.id("_storage"),
    userId: v.string(),
    /** When the server recorded the file (upload route or server-made file). */
    claimedAt: v.number(),
    /** First time it was attached to something its owner keeps (a message, a
     *  queued turn, a logo or banner, a generated image). Unset rows older
     *  than the claim window are orphans and the sweep deletes them. */
    attachedAt: v.optional(v.number()),
    /** Live queued turns naming this never-attached file. While set, the
     *  sweep skips it; released on send, cancel, drop or chat delete. Unset
     *  (not 0) when the last hold goes, so the sweep index sees it again. */
    queuedHolds: v.optional(v.number()),
    /** Every chat a message has put this file in (send, branch copy,
     *  generated image), so a lock or purge in one chat can see the others.
     *  Set to [] on rows written since this field shipped; a row without it
     *  predates tracking and gets a bounded scan of the chat's branches
     *  instead (releaseThreadFiles). Stale entries only keep bytes longer. */
    threadIds: v.optional(v.array(v.id("threads"))),
    /** Set once a file is in more than MAX_TRACKED_THREADS chats. A lock or
     *  purge then never deletes its bytes. */
    threadsOverflow: v.optional(v.boolean()),
    /** Set once the file is claimed as an integration or skill logo or
     *  banner. A lock or purge never deletes it (releaseThreadFiles); the
     *  branding code frees it when the logo or banner is replaced. */
    branding: v.optional(v.boolean()),
  })
    .index("by_storage", ["storageId"])
    .index("by_sweepable", ["attachedAt", "queuedHolds", "claimedAt"]),

  /** One-use upload tickets behind the URL that generateUploadUrl returns.
   *  Only a SHA-256 of the secret is stored. */
  uploadTickets: defineTable({
    userId: v.string(),
    tokenHash: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_token", ["tokenHash"])
    .index("by_user_expires", ["userId", "expiresAt"])
    .index("by_expires", ["expiresAt"]),
};
