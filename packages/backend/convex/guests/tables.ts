import { defineTable } from "convex/server";
import { v } from "convex/values";

import { guestEmailStateValidator, guestStatusValidator } from "./validators";

/* Email guests: one outside person invited by email into one chat, with no
   workspace seat. New table, so existing rows are untouched. What a row
   allows is decided in one place, guests/access.ts, once guests are built. */
export const guestTables = {
  /* One row per invite link. Inviting the same address again revokes the
     earlier pending row and inserts a new one. An address can still end up
     with two accepted rows, for example when someone recreates their
     account, so never read it with unique(). */
  threadGuests: defineTable({
    threadId: v.id("threads"),
    // The chat's workspace when the invite was made; absent for a personal chat.
    workspaceId: v.optional(v.id("workspaces")),
    // Normalized. Access needs this address as the person's verified primary email.
    email: v.string(),
    // SHA-256 of a 32-byte random token. The token itself is never stored.
    tokenHash: v.string(),
    status: guestStatusValidator,
    invitedBy: v.string(),
    createdAt: v.number(),
    // The last moment the link can be accepted. Whether an accepted guest's
    // access ends then too is still open.
    expiresAt: v.number(),
    acceptedSubject: v.optional(v.string()),
    acceptedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    revokedBy: v.optional(v.string()),
    emailState: v.optional(guestEmailStateValidator),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_threadId_and_status", ["threadId", "status"])
    .index("by_threadId_and_email_and_status", ["threadId", "email", "status"])
    .index("by_acceptedSubject_and_status", ["acceptedSubject", "status"])
    .index("by_invitedBy_and_createdAt", ["invitedBy", "createdAt"]),
};
