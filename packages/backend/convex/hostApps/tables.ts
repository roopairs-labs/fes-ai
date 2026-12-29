import { defineTable } from "convex/server";
import { v } from "convex/values";

/* Signing in with a pass from a host app (docs/fes/cloud/host-app-sign-in.md).
   `issuer` is the host app's name for itself in FES_HOST_APPS. */
export const hostAppTables = {
  /** Which account a host app's user has here. Made by hand (links.ts). */
  hostAppLinks: defineTable({
    issuer: v.string(),
    hostUserId: v.string(),
    userId: v.string(),
    createdAt: v.number(),
  })
    .index("by_issuer_and_hostUserId", ["issuer", "hostUserId"])
    .index("by_userId", ["userId"]),

  /** Passes that have been used, kept until long after they expired. */
  usedHostPasses: defineTable({
    issuer: v.string(),
    passId: v.string(),
    expiresAt: v.number(),
  })
    .index("by_issuer_and_passId", ["issuer", "passId"])
    .index("by_expiresAt", ["expiresAt"]),

  /** Every sign-in a pass has opened, from the moment the pass was used. A row
   *  that has ended stays: without it, its session would count as the person's
   *  own. */
  hostSessions: defineTable({
    issuer: v.string(),
    /** The host app's id for the company the person came from. */
    company: v.string(),
    hostUserId: v.string(),
    userId: v.string(),
    /** When we were about to have Clerk make the ticket. Unset, there is none. */
    ticketAt: v.optional(v.number()),
    /** When the host app made its last pass for this session. */
    passMadeAt: v.number(),
    /** It ends then, unless the host app says that AI is still on. */
    until: v.number(),
    /** Clerk's id, once the ticket has been used. */
    sessionId: v.optional(v.string()),
    endedAt: v.optional(v.number()),
    endedWhy: v.optional(v.string()),
  })
    .index("by_sessionId", ["sessionId"])
    .index("by_userId_and_ticketAt", ["userId", "ticketAt"])
    .index("by_userId_and_endedAt", ["userId", "endedAt"])
    .index("by_issuer_and_company_and_endedAt", ["issuer", "company", "endedAt"]),

  /** Everyone a ticket was ever made for. Any session of theirs that is neither
   *  in here nor in hostSessions could be from a ticket, so it is refused. */
  hostPeople: defineTable({
    userId: v.string(),
    /** Clerk's ids for the sessions that are known to be their own. */
    ownSessions: v.array(v.string()),
  }).index("by_userId", ["userId"]),

  /** What a session from a host app has started that can still be going when it
   *  ends: a reply (its stream, or its message in a locked chat), a queued
   *  message, or an approval. */
  hostSessionWork: defineTable({
    hostSessionId: v.id("hostSessions"),
    work: v.string(),
  })
    .index("by_work", ["work"])
    .index("by_hostSessionId", ["hostSessionId"]),

  /** What a host app last said about AI in one of its companies, by its own
   *  clock. */
  hostCompanies: defineTable({
    issuer: v.string(),
    company: v.string(),
    offAt: v.optional(v.number()),
    onAt: v.optional(v.number()),
  }).index("by_issuer_and_company", ["issuer", "company"]),

  /** One row per host app: how many of its passes were refused this minute. */
  hostPassRefusals: defineTable({
    issuer: v.string(),
    minute: v.number(),
    count: v.number(),
  }).index("by_issuer", ["issuer"]),
};
