import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { asksForMore } from "./authConfigs";
import { connectorCard, type ConnectorCard } from "./browse";
import { CURATED_TOOLKITS } from "./catalog";
import { composioApiKey, createComposioClient } from "./composioApi";
import { userFacing } from "./errors";
import { isOffered } from "./offered";
import { takeOrRefuse } from "./quota";
import { currentInstall } from "./rows";
import { needsPin } from "./state";
import { action, mutation, query } from "../membership/guard";
import type { ConnectorStatus } from "./validators";

// What Settings > Connectors reads: the curated list with cached branding,
// the user's own connections, and whether this server has Composio at all.

const SEARCH_LIMIT = 30;

/** "finishing": connected at Composio, but its session isn't pinned to the
 * account yet, so chats can't use it (flow.pinSession still running). */
export type DisplayStatus = ConnectorStatus | "finishing";

export type ConnectionView = {
  serverId: Doc<"mcpServers">["_id"];
  toolkit: string;
  name: string;
  status: DisplayStatus;
  error: string | null;
  connectedAt: number | null;
  /** How people connect it, in plain words (offered.ts). */
  signIn?: string;
  /** Who signed in ("sam@example.com"). Null until Composio has said, and for
   *  apps that never do. */
  account: string | null;
  /** A committed account exists at Composio, so "Disconnect and revoke
   *  access" applies whatever the status (connected, finishing, or a row
   *  that needs a reconnect). */
  canRevoke: boolean;
};

/** A "Disconnect and revoke access" Settings still reports on after the row
 * is gone: "removing" until Composio confirmed the revoke request itself;
 * then "removed" when it reported every grant subject revoked, or
 * "partial" when it reported less (best effort, see state.isFullRevoke);
 * "failed" when it never confirmed (Composio can't revoke the app, its
 * answer wasn't the documented REVOKED shape, or the account was deleted
 * first). */
export type RevocationView = {
  cleanupId: Doc<"composioCleanup">["_id"];
  toolkit: string;
  name: string;
  state: "removing" | "removed" | "partial" | "failed";
  /** When the disconnect was asked for, to tell reminders apart. */
  at: number;
};

/** The status Settings shows: a credential the gateway saw rejected (401)
 * reads as "Needs reconnect" even before Composio's webhook arrives, and a
 * connected row reads "Finishing setup" until its session is pinned. */
function displayStatus(row: Doc<"mcpServers">): DisplayStatus {
  const install = currentInstall(row);
  if (!install) return "needs_reconnect";
  if (install.status === "connected" && row.authExpiredAt !== undefined) {
    return "needs_reconnect";
  }
  if (needsPin(install)) return "finishing";
  return install.status;
}

/** Most entries Settings shows per revoke state (newest first). */
const REVOCATION_SCAN_LIMIT = 50;
/** How far past the limit unresolved entries are counted for "+N more". */
const REVOCATION_COUNT_LIMIT = 250;

export type RevocationsOverview = {
  revocations: RevocationView[];
  /** Unresolved reminders past the per-state limit, so Settings can say
   *  "+N more": pending ones (still being removed, can't be dismissed) apart
   *  from partial and failed ones. `*Capped`: at least that many (counting
   *  stops at REVOCATION_COUNT_LIMIT per state). */
  hiddenPending: number;
  hiddenPendingCapped: boolean;
  hiddenSettled: number;
  hiddenSettledCapped: boolean;
};

const VIEW_STATE = {
  pending: "removing",
  partial: "partial",
  failed: "failed",
  removed: "removed",
} as const satisfies Record<NonNullable<Doc<"composioCleanup">["revokeState"]>, RevocationView["state"]>;

/**
 * A user's revoke reminders, newest first. Each unresolved state (pending,
 * partial, failed) is its own bounded read, so no number of newer
 * successes can crowd an older unconfirmed revoke out; every such entry
 * shows. Confirmed full revokes come from a separate bounded read, newest
 * per toolkit only.
 */
async function revocationsFor(
  ctx: { db: QueryCtx["db"] },
  userId: string,
): Promise<RevocationsOverview> {
  const read = (revokeState: keyof typeof VIEW_STATE, limit: number) =>
    ctx.db
      .query("composioCleanup")
      .withIndex("by_user_revoke_state", (q) =>
        q.eq("userId", userId).eq("dismissedAt", undefined).eq("revokeState", revokeState),
      )
      .order("desc")
      .take(limit);
  const [pendingAll, partialAll, failedAll, removed] = await Promise.all([
    read("pending", REVOCATION_COUNT_LIMIT),
    read("partial", REVOCATION_COUNT_LIMIT),
    read("failed", REVOCATION_COUNT_LIMIT),
    read("removed", REVOCATION_SCAN_LIMIT),
  ]);
  const unresolved = [pendingAll, partialAll, failedAll];
  const over = (all: unknown[]) => Math.max(0, all.length - REVOCATION_SCAN_LIMIT);
  const capped = (all: unknown[]) => all.length >= REVOCATION_COUNT_LIMIT;
  const [pending, partial, failed] = unresolved.map((all) => all.slice(0, REVOCATION_SCAN_LIMIT));
  const newestRemoved = new Map<string, Doc<"composioCleanup">>();
  for (const entry of removed) {
    if (entry.toolkit && !newestRemoved.has(entry.toolkit)) newestRemoved.set(entry.toolkit, entry);
  }
  const revocations = [...pending!, ...partial!, ...failed!, ...newestRemoved.values()]
    .filter((entry) => entry.kind === "account" && entry.toolkit && entry.revokeState)
    .sort((a, b) => b._creationTime - a._creationTime)
    .map((entry) => ({
      cleanupId: entry._id,
      toolkit: entry.toolkit!,
      name: entry.name ?? entry.toolkit!,
      state: VIEW_STATE[entry.revokeState!],
      at: entry.createdAt,
    }));
  return {
    revocations,
    hiddenPending: over(pendingAll),
    hiddenPendingCapped: capped(pendingAll),
    hiddenSettled: over(partialAll) + over(failedAll),
    hiddenSettledCapped: capped(partialAll) || capped(failedAll),
  };
}

export const overview = query({
  args: {},
  handler: async (ctx) => {
    const configured = composioApiKey() !== null;
    const saved = (slug: string) =>
      ctx.db
        .query("composioToolkits")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .unique();
    const identity = await ctx.auth.getUserIdentity();
    const rows = identity
      ? await ctx.db
          .query("mcpServers")
          .withIndex("by_user", (q) => q.eq("userId", identity.subject))
          .collect()
      : [];
    const attempts = new Map(
      rows
        .filter((row) => !row.integrationId)
        .map((row) => currentInstall(row))
        .map((install) => [install?.toolkit, install?.attempt]),
    );
    const curated: ConnectorCard[] = await Promise.all(
      CURATED_TOOLKITS.map(async ({ slug, name }) => {
        const cached = await saved(slug);
        return {
          slug,
          name: cached?.name ?? name,
          description: cached?.description ?? "",
          logoUrl: cached?.logoUrl ?? null,
          categories: cached?.categories ?? [],
          signIn: cached?.signIn,
          asksForMore: await asksForMore(ctx, slug, attempts.get(slug)),
        };
      }),
    );

    const connections: ConnectionView[] = [];
    for (const row of rows) {
      const install = currentInstall(row);
      if (!install || row.integrationId) continue;
      connections.push({
        serverId: row._id,
        toolkit: install.toolkit,
        name: row.name,
        status: displayStatus(row),
        error: install.error ?? row.lastError ?? null,
        connectedAt: row.lastConnectedAt ?? null,
        signIn: (await saved(install.toolkit))?.signIn,
        account: install.accountName ?? null,
        canRevoke: install.connectedAccountId !== undefined,
      });
    }
    const { revocations, ...hiddenRevocations } = identity
      ? await revocationsFor(ctx, identity.subject)
      : {
          revocations: [],
          hiddenPending: 0,
          hiddenPendingCapped: false,
          hiddenSettled: 0,
          hiddenSettledCapped: false,
        };
    return {
      configured,
      signedIn: identity !== null,
      curated,
      connections,
      revocations,
      hiddenRevocations,
    };
  },
});

/** Hide a settled revoke status ("removed" or "failed") in Settings. The
 * record stays for follow-up; a pending one can't be hidden. */
export const dismissRevocation = mutation({
  args: { cleanupId: v.id("composioCleanup") },
  handler: async (ctx, { cleanupId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Sign in first.");
    const entry = await ctx.db.get(cleanupId);
    if (!entry || entry.userId !== identity.subject) return null;
    if (entry.revokeState === undefined || entry.revokeState === "pending") return null;
    await ctx.db.patch(cleanupId, { dismissedAt: Date.now() });
    return null;
  },
});

/** The "More" view of a page opened before browse.ts: the catalog's most used
 *  apps, or a search. It asks Composio only until the catalog is saved. */
export const searchCatalog = action({
  args: { search: v.string() },
  handler: async (ctx, args): Promise<ConnectorCard[]> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Sign in to browse connectors.");
    const key = composioApiKey();
    if (!key) throw new ConvexError("Connectors are not set up on this server.");
    await takeOrRefuse(ctx, identity.subject, "search");
    const search = args.search.trim().slice(0, 80);
    const saved: ConnectorCard[] | null = await ctx.runQuery(internal.connectors.browse.saved, {
      search,
      limit: SEARCH_LIMIT,
    });
    if (saved) return saved;
    try {
      const { toolkits } = await createComposioClient(key).listToolkits({
        search: search || undefined,
        limit: SEARCH_LIMIT,
      });
      return toolkits.filter(isOffered).map(connectorCard);
    } catch (error) {
      throw userFacing(error, "Couldn't search connectors. Try again.");
    }
  },
});
