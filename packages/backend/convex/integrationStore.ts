import { Autumn } from "autumn-js";
import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  query as publicQuery,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type QueryCtx,
} from "./_generated/server";
import { startConnect } from "./connectors/flow";
import { composioStatus } from "./connectors/state";
import { isPaidCustomer } from "./inference/billing";
import { encryptSecret } from "./inference/crypto";
import { mcpListTools, type McpHeader } from "./inference/mcp";
import { diagnosticFromThrownError, isAuthFailure } from "./inference/mcpDiagnostics";
import { isApproved, reviewedListing } from "./integrationListing";
import { HEADER_VALUE, MAX_MCP_SERVERS_PER_USER, SERVER_LIMIT_MESSAGE } from "./mcpServers";
import { accessGateFor, isAccessDenial } from "./membership/accessGate";
import {
  action,
  assertStillAllowed,
  membershipError,
  query,
  signedInIdentity,
} from "./membership/guard";
import { isTransientStatus } from "./outbound/call";
import { refuseWhenTurnedOff } from "./workspaceModules";

// The user-facing side of the integration store: browsing approved
// integrations, installing one, and managing the installs. Registration and
// review live in convex/integrations.ts (the console backend); this file is
// what the Whirl app's /integrations page talks to.
//
// An install is just an `mcpServers` row with `integrationId` pointing back at
// the store listing — so installed integrations ride the exact same runtime
// path (tool discovery, OAuth, encrypted headers) as hand-added servers, and
// the existing mcpServers/mcpOAuthFlow mutations handle enable/disable,
// delete, and the OAuth consent flow.

const MAX_STORE_ENTRIES = 200;
const MAX_SECRET_VALUE_LENGTH = 4096;

/** Listable = approved by an admin, switched on by its developer, installable. */
function isListable(row: Doc<"integrations">): boolean {
  return isApproved(row) && row.enabled && Boolean(row.mcpUrl);
}

/** Composio listings whose toolkit needs an account run the hosted connect
 * flow at install time; no-auth toolkits (and everything else) don't. */
function needsComposioConnect(row: Doc<"integrations">): boolean {
  return Boolean(row.composio && row.composio.noAuth !== true);
}

/** Whether an install row is fully usable: Composio installs must have their
 * connected account ACTIVE; OAuth installs must hold a grant. */
function isInstallConnected(server: Doc<"mcpServers">): boolean {
  if (server.composio) return composioStatus(server.composio) === "connected";
  return server.authMode !== "oauth" || server.oauth?.connected === true;
}

/** The store-shopper's view of a listing: branding + auth recipe, no mcpUrl. */
async function toStoreEntry(ctx: QueryCtx, row: Doc<"integrations">) {
  return {
    id: row._id,
    name: row.name,
    description: row.description,
    author: row.author,
    // The shelf the browse page groups this listing under; null until the
    // classifier has been by (clients bucket that as "Everything else").
    category: row.category ?? null,
    verified: row.verified === true,
    logoUrl: row.logoId
      ? await ctx.storage.getUrl(row.logoId)
      : (row.logoUrl ?? null),
    bannerUrl: row.bannerId ? await ctx.storage.getUrl(row.bannerId) : null,
    iconSvg: row.iconSvg,
    authMode: row.authMode ?? "none",
    authFields: row.authFields ?? [],
    authInstructions: row.authInstructions,
    tools: row.tools ?? [],
    // True => installing pops Composio's hosted sign-in (like OAuth, minus
    // the MCP-spec dance). The client keys its install flow off this.
    composioConnect: needsComposioConnect(row),
  };
}

/** The signed-in user's install rows, keyed by store listing. */
async function installsByIntegration(ctx: QueryCtx, userId: string) {
  const servers = await ctx.db
    .query("mcpServers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const map = new Map<Id<"integrations">, Doc<"mcpServers">>();
  for (const server of servers) {
    if (server.integrationId) map.set(server.integrationId, server);
  }
  return map;
}

/**
 * The storefront: every approved + enabled integration, alphabetical, plus
 * (when signed in) whether the caller already has it installed.
 */
export const listStore = publicQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("integrations")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .take(MAX_STORE_ENTRIES);
    const listable = rows.filter(isListable);
    listable.sort((a, b) => a.name.localeCompare(b.name));

    const identity = await signedInIdentity(ctx);
    const installed = identity
      ? await installsByIntegration(ctx, identity.subject)
      : new Map<Id<"integrations">, Doc<"mcpServers">>();

    return Promise.all(
      listable.map(async (row) => {
        const server = installed.get(row._id);
        return {
          ...(await toStoreEntry(ctx, row)),
          installedServerId: server?._id ?? null,
          // An install the user never finished signing into (OAuth or
          // Composio connect) isn't "installed" yet — the UI offers to
          // resume the flow instead.
          installedConnected: server ? isInstallConnected(server) : false,
        };
      }),
    );
  },
});

/**
 * The caller's installed integrations for the manage tab: the install row
 * (enable/disable, OAuth status) joined with the listing's branding. A listing
 * that was deleted or unlisted after install still shows — the server row
 * keeps working — just with whatever branding survives.
 */
export const listInstalled = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const servers = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", identity.subject))
      .collect();
    const installs = servers
      .filter((s) => s.integrationId)
      .sort((a, b) => b.createdAt - a.createdAt);
    return Promise.all(
      installs.map(async (server) => {
        const listing = await reviewedListing(ctx, server.integrationId);
        return {
          serverId: server._id,
          name: listing?.name ?? server.name,
          description: listing?.description,
          author: listing?.author,
          verified: listing?.verified === true,
          logoUrl: listing?.logoId
            ? await ctx.storage.getUrl(listing.logoId)
            : (listing?.logoUrl ?? null),
          iconSvg: listing?.iconSvg,
          // Developer-written action phrases per tool ("Searching your
          // issues") — chat shows these while the model runs the tool.
          tools: listing?.tools ?? [],
          // Read from the install, so Connect stays while the listing is in review.
          authMode: server.authMode === "oauth" ? ("oauth" as const) : (listing?.authMode ?? "none"),
          enabled: server.enabled,
          oauthConnected: server.oauth?.connected === true,
          // Composio installs: whether this row runs the hosted connect flow
          // and whether the user's account is linked yet.
          composioConnect: Boolean(server.composio),
          composioConnected: server.composio
            ? composioStatus(server.composio) === "connected"
            : false,
          // The credential used to work and stopped: a reconnect, not a
          // first-time setup, and the row says so in red.
          needsReauth:
            server.authExpiredAt !== undefined ||
            (server.composio !== undefined &&
              composioStatus(server.composio) === "needs_reconnect"),
          authExpiredAt: server.authExpiredAt,
          lastError: server.lastError,
          installedAt: server.createdAt,
        };
      }),
    );
  },
});

// How many matches the suggestIntegrations chat tool gets back. These are the
// model's shortlist, not the user's — it reads them as text and cards exactly
// one — so the ceiling is about keeping the tool result small, not about
// keeping the screen tidy.
const SUGGESTION_LIMIT = 6;

/**
 * Rank listings against a capability query for the chat's suggestIntegrations
 * tool. Name hits beat description hits beat tool-blurb hits; verified
 * listings break ties. An empty query means "show me what's around" — the
 * verified shelf, alphabetical.
 */
function scoreListing(row: Doc<"integrations">, tokens: string[]): number {
  if (tokens.length === 0) return row.verified === true ? 1 : 0.5;
  const name = row.name.toLowerCase();
  const description = row.description?.toLowerCase() ?? "";
  const author = row.author?.toLowerCase() ?? "";
  const toolText = (row.tools ?? [])
    .map((t) => `${t.name} ${t.description}`)
    .join(" ")
    .toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (name.includes(token)) score += 6;
    if (description.includes(token)) score += 3;
    if (toolText.includes(token)) score += 2;
    if (author.includes(token)) score += 1;
  }
  if (score > 0 && row.verified === true) score += 0.5;
  return score;
}

/**
 * The chat model's window into the store (via the suggestIntegrations tool):
 * approved + enabled listings ranked against a capability query, each flagged
 * with whether this user already has it installed. Internal — the stream
 * action passes the userId it authenticated itself.
 */
export const searchForSuggestion = internalQuery({
  args: {
    userId: v.string(),
    query: v.string(),
  },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("integrations")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .take(MAX_STORE_ENTRIES);
    const tokens = args.query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 1);
    const ranked = rows
      .filter(isListable)
      .map((row) => ({ row, score: scoreListing(row, tokens) }))
      .filter(({ score }) => score > 0)
      .sort(
        (a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name),
      )
      .slice(0, SUGGESTION_LIMIT);

    const installed = await installsByIntegration(ctx, args.userId);
    return ranked.map(({ row }) => ({
      integrationId: row._id,
      name: row.name,
      description: row.description,
      author: row.author,
      verified: row.verified === true,
      authMode: row.authMode ?? "none",
      needsSignIn: (row.authMode ?? "none") === "oauth" || needsComposioConnect(row),
      installed: installed.has(row._id),
    }));
  },
});

/**
 * Hydrates the chat's inline suggestion cards: the listed subset of store
 * entries by id, in the same shape as listStore, plus the caller's install
 * state (reactive — installing from the card flips it to "Installed" live).
 * Listings that were unlisted since the suggestion was made just drop out.
 */
export const listSuggested = query({
  args: { ids: v.array(v.id("integrations")) },
  handler: async (ctx, args) => {
    const rows = await Promise.all(
      args.ids.slice(0, SUGGESTION_LIMIT).map((id) => ctx.db.get(id)),
    );
    const listable = rows.filter(
      (row): row is Doc<"integrations"> => row !== null && isListable(row),
    );

    const identity = await ctx.auth.getUserIdentity();
    const installed = identity
      ? await installsByIntegration(ctx, identity.subject)
      : new Map<Id<"integrations">, Doc<"mcpServers">>();

    return Promise.all(
      listable.map(async (row) => {
        const server = installed.get(row._id);
        return {
          ...(await toStoreEntry(ctx, row)),
          installedServerId: server?._id ?? null,
          installedConnected: server ? isInstallConnected(server) : false,
        };
      }),
    );
  },
});

/** The listing for a new install. Throws when this person can't install it. */
async function installableListing(
  ctx: QueryCtx,
  userId: string,
  id: Id<"integrations">,
): Promise<Doc<"integrations">> {
  const row = await ctx.db.get(id);
  if (!row || !isListable(row)) {
    throw new ConvexError("That integration isn't available right now.");
  }

  // Bounded like addServer: below the cap this reads every row, so the
  // duplicate check is complete; at the cap the install is refused anyway.
  const servers = await ctx.db
    .query("mcpServers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(MAX_MCP_SERVERS_PER_USER);
  if (servers.some((s) => s.integrationId === id)) {
    throw new ConvexError("You already have this integration installed.");
  }
  if (servers.length >= MAX_MCP_SERVERS_PER_USER) {
    throw new ConvexError(SERVER_LIMIT_MESSAGE);
  }
  return row;
}

/** What was pasted for an "apiKey" listing, as the headers its app reads.
 *  Empty for every other listing. */
function pastedKeys(
  { authMode, authFields = [] }: Doc<"integrations">,
  secrets: McpHeader[] = [],
): McpHeader[] {
  if (authMode !== "apiKey") return [];
  const pasted = new Map(secrets.map(({ key, value }) => [key, value.trim()]));
  return authFields.map(({ key, label }) => {
    const value = pasted.get(key);
    if (!value) throw new ConvexError(`Fill in "${label}" first.`);
    if (value.length > MAX_SECRET_VALUE_LENGTH) {
      throw new ConvexError(`"${label}" is too long.`);
    }
    if (!HEADER_VALUE.test(value)) {
      throw new ConvexError(
        `"${label}" has a character that can't be sent, such as "…" or a line break. Copy it again.`,
      );
    }
    return { key, value };
  });
}

/** Lists the app's tools with the pasted keys. Throws with what to tell the
 *  person when the app turns the keys down, or can't say if they work. */
async function tryKeys(
  ctx: ActionCtx,
  userId: string,
  { name, mcpUrl }: Doc<"integrations">,
  keys: McpHeader[],
): Promise<void> {
  const access = accessGateFor(ctx, userId);
  const several = keys.length > 1;
  try {
    const tools = await mcpListTools(mcpUrl!, keys, {
      beforeRequest: () => access.allowed(),
    });
    // Every listing has tools, so an empty list isn't a yes.
    if (tools.length > 0) return;
  } catch (error) {
    if (isAccessDenial(error)) throw membershipError("NOT_A_MEMBER");
    const failure = diagnosticFromThrownError("tools/list", error);
    if (isAuthFailure(failure)) {
      throw new ConvexError(
        several
          ? `${name} refused those keys. Check them and paste them again.`
          : `${name} refused that key. Check it and paste it again.`,
      );
    }
    if (
      failure.code === "TIMEOUT" ||
      failure.code === "CONNECTION_ERROR" ||
      isTransientStatus(failure.status ?? 0)
    ) {
      throw new ConvexError(`Couldn't reach ${name}, so nothing was saved. Try again in a moment.`);
    }
  }
  throw new ConvexError(
    `${name} didn't connect, so nothing was saved. Check the ${several ? "keys" : "key"}, or try again later.`,
  );
}

/**
 * Install a store integration: create the linked `mcpServers` row. For
 * "apiKey" listings, `secrets` carries the user's value for each auth field.
 * The app has to accept them first; then they are encrypted and stored as
 * headers, never returned to any client. OAuth listings connect afterwards
 * via the standard mcpOAuthFlow:startOAuth popup.
 *
 * An action so it can ask Autumn about the caller's plan — integrations are
 * paid-only, enforced here (and again at runtime in the stream), with the
 * client's upgrade modal as mere UX on top. The write itself happens in
 * `installInternal` below.
 */
export const install = action({
  args: {
    id: v.id("integrations"),
    secrets: v.optional(
      v.array(v.object({ key: v.string(), value: v.string() })),
    ),
  },
  handler: async (ctx, args): Promise<{ serverId: Id<"mcpServers"> }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    await refuseWhenTurnedOff(ctx, identity.subject, "integrations");

    // Same gate as mcpServers.testConnection / mcpOAuthFlow.startOAuth: skip
    // only when Autumn isn't configured (local dev without billing).
    const autumnSecretKey = process.env.AUTUMN_SECRET_KEY;
    if (autumnSecretKey) {
      const autumn = new Autumn({ secretKey: autumnSecretKey });
      const paid = await isPaidCustomer({
        autumn,
        customerId: identity.subject,
      });
      if (!paid) throw new ConvexError("Integrations are a paid feature.");
    }

    const listing: Doc<"integrations"> = await ctx.runQuery(
      internal.integrationStore.getInstallable,
      { id: args.id },
    );
    const keys = pastedKeys(listing, args.secrets);
    if (keys.length > 0) await tryKeys(ctx, identity.subject, listing, keys);

    const result: { serverId: Id<"mcpServers"> } = await ctx.runMutation(
      internal.integrationStore.installInternal,
      { ...args, triedUrl: listing.mcpUrl },
    );
    // No-auth Composio toolkits need a session but no sign-in, so they go
    // live here instead of through the connect popup.
    if (listing.composio?.noAuth) {
      await startConnect(ctx, identity.subject, result.serverId);
    }
    return result;
  },
});

/** The checks the install write makes, for `install` to make first: no key is
 *  sent to an app when the install couldn't be saved anyway. */
export const getInstallable = internalQuery({
  args: { id: v.id("integrations") },
  handler: async (ctx, { id }): Promise<Doc<"integrations">> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    return await installableListing(ctx, identity.subject, id);
  },
});

/** The install write, called from the paid-gated `install` action above.
 *  Checks the caller's seat again in its own transaction. */
export const installInternal = internalMutation({
  args: {
    id: v.id("integrations"),
    secrets: v.optional(
      v.array(v.object({ key: v.string(), value: v.string() })),
    ),
    /** The address where the app just accepted these keys. */
    triedUrl: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ serverId: Id<"mcpServers"> }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    const userId = identity.subject;
    await assertStillAllowed(ctx, userId);

    const row = await installableListing(ctx, userId, args.id);
    const keys = pastedKeys(row, args.secrets);
    // An admin can edit a live listing. Keys only go to the address that took them.
    if (keys.length > 0 && args.triedUrl !== row.mcpUrl) {
      throw new ConvexError(`${row.name} was just changed. Try again.`);
    }
    const headers: { key: string; valueCipher: string }[] = [];
    for (const { key, value } of keys) {
      headers.push({ key, valueCipher: await encryptSecret(value) });
    }

    // Composio-backed extensions connect per user through a v3.1 session
    // (connectors/flow.ts): the connect step swaps in the session's MCP URL,
    // and runtime attaches the org key from env. Until then the install is
    // "pending" and out of the model's reach.
    const now = Date.now();
    const serverId = await ctx.db.insert("mcpServers", {
      userId,
      name: row.name,
      url: row.mcpUrl!,
      enabled: true,
      integrationId: args.id,
      authMode: row.authMode === "oauth" ? "oauth" : "headers",
      headers,
      composio: row.composio
        ? { toolkit: row.composio.slug, status: "pending" }
        : undefined,
      lastConnectedAt: keys.length > 0 ? now : undefined,
      createdAt: now,
      updatedAt: now,
    });
    return { serverId };
  },
});

// --- Composio account connect (install-time auth) -----------------------------
//
// Composio's MCP endpoints don't speak MCP-spec OAuth; auth is a "connected
// account" Composio manages per user. Connecting mints a hosted link (fresh
// each click) through the same core as Settings > Connectors, and the shared
// /composio/oauth/callback route (connectors/http.ts) flips the install on.

/** Mint a hosted Composio sign-in link for a store install. */
export const startComposioConnect = action({
  args: { id: v.id("mcpServers") },
  handler: async (ctx, args): Promise<{ redirectUrl: string }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    const { redirectUrl } = await startConnect(ctx, identity.subject, args.id);
    if (!redirectUrl) throw new ConvexError("This integration is already connected.");
    return { redirectUrl };
  },
});
