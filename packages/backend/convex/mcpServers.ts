import { Autumn } from "autumn-js";
import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { mcpServerRevision } from "./agentKit/binding";
import { decryptSecret, encryptSecret } from "./inference/crypto";
import { isPaidCustomer } from "./inference/billing";
import { mcpListTools, type McpHeader } from "./inference/mcp";
import {
  GrantChangedError,
  resolveBearer,
  sameStoredRefreshToken,
  TokenRequestUnknownError,
} from "./inference/mcpOAuth";
import { assertSafeFetchUrl } from "./inference/urlSafety";
import { closeOAuthFlows } from "./mcpOAuthFlow";
import { accessGateFor, gatedFetch, isAccessDenial } from "./membership/accessGate";
import { action, isStillAllowed, mutation, query } from "./membership/guard";
import { removeRowWithProviderCleanup } from "./connectors/rows";

// Caps so a user can't bloat a single row. Headers are small pairs (e.g.
// `Authorization: Bearer …`), so 10 is plenty.
export const MAX_HEADERS_PER_SERVER = 10;
/** Every server a user has rides each chat turn's prompt, so the count is
 *  capped. Counts every row: custom servers, store installs and connectors. */
export const MAX_MCP_SERVERS_PER_USER = 25;
export const SERVER_LIMIT_MESSAGE = `You can connect up to ${MAX_MCP_SERVERS_PER_USER} servers. Remove one to add another.`;
const MAX_NAME_LENGTH = 60;
const MAX_URL_LENGTH = 2048;
const MAX_HEADER_KEY_LENGTH = 120;
const MAX_HEADER_VALUE_LENGTH = 4096;

// A saved header value or sign-in belongs to the exact address it was saved
// for. Testing or saving another address asks for it again.
const retypeHeaderMessage = (key: string) =>
  `Enter the value for "${key}" again. A saved value only goes to the address it was saved for.`;
const RECONNECT_MESSAGE =
  "Save the new address, then connect again. A sign-in only works at the address it was made for.";
// A connector's URL is the session Composio minted and its key is attached at
// call time; neither is the user's to edit or test here.
const CONNECTOR_MESSAGE =
  "Connectors manage their own address and sign-in. Reconnect it from Settings > Connectors instead.";

/** A header as the client sends it: a value of `undefined` means "keep the
 * existing one" (used when editing without re-typing a masked secret). */
const headerInputValidator = v.object({
  key: v.string(),
  value: v.optional(v.string()),
});

type HeaderInput = { key: string; value?: string };

/** What the client sees for a server: never any ciphertext or plaintext. */
type ServerView = {
  id: Id<"mcpServers">;
  name: string;
  url: string;
  enabled: boolean;
  // True for rows installed from the integration store — the settings list
  // shows those as integrations, not as hand-added servers.
  fromStore: boolean;
  authMode: "headers" | "oauth";
  headers: { key: string; hasValue: boolean }[];
  // OAuth status (no tokens/secrets): whether a valid grant is stored.
  oauthConnected: boolean;
  // The credential used to work and stopped — this row owes a reconnect.
  needsReauth: boolean;
  lastConnectedAt?: number;
  lastError?: string;
  updatedAt: number;
};

function toView(row: Doc<"mcpServers">): ServerView {
  return {
    id: row._id,
    name: row.name,
    url: row.url,
    enabled: row.enabled,
    // Composio connectors live in Settings > Connectors, not with the
    // hand-added servers.
    fromStore: row.integrationId !== undefined || row.composio !== undefined,
    authMode: row.authMode ?? "headers",
    headers: (row.headers ?? []).map((h) => ({
      key: h.key,
      hasValue: h.valueCipher.length > 0,
    })),
    oauthConnected: row.oauth?.connected === true,
    needsReauth: row.authExpiredAt !== undefined,
    lastConnectedAt: row.lastConnectedAt,
    lastError: row.lastError,
    updatedAt: row.updatedAt,
  };
}

async function requireUserId(ctx: {
  auth: { getUserIdentity: () => Promise<{ subject: string } | null> };
}) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Not authenticated");
  return identity.subject;
}

function normalizeUrl(raw: string): string {
  const url = raw.trim();
  if (url.length > MAX_URL_LENGTH) {
    throw new Error("That URL is too long.");
  }
  // Requires https and rejects internal hosts — secrets ride on this URL, and
  // we fetch it server-side, so plain http / private hosts aren't allowed.
  assertSafeFetchUrl(url);
  return url;
}

function normalizeName(raw: string): string {
  const name = raw.trim().slice(0, MAX_NAME_LENGTH);
  if (!name) throw new Error("Give the server a name.");
  return name;
}

/**
 * Build the stored header rows from client input, encrypting any newly supplied
 * value and reusing the existing ciphertext (matched by key) when the value was
 * left blank — so editing a server without re-typing a secret keeps it. At a
 * new address (`addressChanged`) a blank one is refused instead.
 */
async function buildHeaderRows(
  input: HeaderInput[] | undefined,
  existing: Doc<"mcpServers">["headers"],
  addressChanged = false,
): Promise<{ key: string; valueCipher: string }[]> {
  if (!input) return existing ?? [];
  const trimmed = input
    .map((h) => ({ key: h.key.trim(), value: h.value }))
    .filter((h) => h.key.length > 0)
    .slice(0, MAX_HEADERS_PER_SERVER);

  const existingByKey = new Map(
    (existing ?? []).map((h) => [h.key, h.valueCipher]),
  );

  const rows: { key: string; valueCipher: string }[] = [];
  for (const h of trimmed) {
    if (h.key.length > MAX_HEADER_KEY_LENGTH) {
      throw new Error("A header name is too long.");
    }
    if (h.value === undefined || h.value === "") {
      // Keep the existing secret for this key; skip the header entirely if it's
      // brand new with no value (nothing to store).
      const prior = existingByKey.get(h.key);
      if (prior && addressChanged) throw new ConvexError(retypeHeaderMessage(h.key));
      if (prior) rows.push({ key: h.key, valueCipher: prior });
      continue;
    }
    if (h.value.length > MAX_HEADER_VALUE_LENGTH) {
      throw new Error("A header value is too long.");
    }
    rows.push({ key: h.key, valueCipher: await encryptSecret(h.value) });
  }
  return rows;
}

/** The signed-in user's MCP servers, without any secret values. */
export const listServers = query({
  args: {},
  handler: async (ctx): Promise<ServerView[]> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const rows = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", identity.subject))
      .collect();
    return rows.sort((a, b) => a.createdAt - b.createdAt).map(toView);
  },
});

/** Add a remote MCP server for the signed-in user. */
export const addServer = mutation({
  args: {
    name: v.string(),
    url: v.string(),
    authMode: v.optional(v.union(v.literal("headers"), v.literal("oauth"))),
    headers: v.optional(v.array(headerInputValidator)),
  },
  handler: async (
    ctx,
    { name, url, authMode, headers },
  ): Promise<Id<"mcpServers">> => {
    const userId = await requireUserId(ctx);
    const existing = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(MAX_MCP_SERVERS_PER_USER);
    if (existing.length >= MAX_MCP_SERVERS_PER_USER) {
      throw new ConvexError(SERVER_LIMIT_MESSAGE);
    }

    const mode = authMode ?? "headers";
    const now = Date.now();
    const id = await ctx.db.insert("mcpServers", {
      userId,
      name: normalizeName(name),
      url: normalizeUrl(url),
      enabled: true,
      authMode: mode,
      // OAuth servers carry no static headers; they authenticate via tokens.
      headers: mode === "oauth" ? [] : await buildHeaderRows(headers, undefined),
      createdAt: now,
      updatedAt: now,
    });
    return id;
  },
});

/** Edit a server's name, URL, or headers. */
export const updateServer = mutation({
  args: {
    id: v.id("mcpServers"),
    name: v.optional(v.string()),
    url: v.optional(v.string()),
    headers: v.optional(v.array(headerInputValidator)),
  },
  handler: async (ctx, { id, name, url, headers }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== userId) throw new Error("Server not found");
    if (row.composio !== undefined && (url !== undefined || headers !== undefined)) {
      throw new ConvexError(CONNECTOR_MESSAGE);
    }

    const nextUrl = url !== undefined ? normalizeUrl(url) : undefined;
    const urlChanged = nextUrl !== undefined && nextUrl !== row.url;
    // An OAuth server's tokens are minted for a specific resource. If the URL
    // changes, the stored grant must not be reused — sending it to the new host
    // would leak a bearer token. Drop the grant and force a reconnect.
    const clearGrant =
      urlChanged && row.authMode === "oauth" && row.oauth !== undefined;
    // A sign-in still open is for the old address too.
    if (urlChanged) await closeOAuthFlows(ctx, id);
    // An address edit that leaves the headers out still has to settle them.
    const headerInput =
      headers ?? (urlChanged ? row.headers?.map(({ key }) => ({ key })) : undefined);

    await ctx.db.patch(id, {
      ...(name !== undefined ? { name: normalizeName(name) } : {}),
      ...(nextUrl !== undefined ? { url: nextUrl } : {}),
      ...(headerInput !== undefined
        ? { headers: await buildHeaderRows(headerInput, row.headers, urlChanged) }
        : {}),
      ...(clearGrant
        ? {
            oauth: {
              ...row.oauth!,
              accessTokenCipher: undefined,
              refreshTokenCipher: undefined,
              expiresAt: undefined,
              connected: false,
            },
            lastConnectedAt: undefined,
            lastError: undefined,
          }
        : {}),
      updatedAt: Date.now(),
    });
    return null;
  },
});

/** Toggle a server on or off without deleting it. */
export const setServerEnabled = mutation({
  args: { id: v.id("mcpServers"), enabled: v.boolean() },
  handler: async (ctx, { id, enabled }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== userId) throw new Error("Server not found");
    await ctx.db.patch(id, { enabled, updatedAt: Date.now() });
    return null;
  },
});

/** Delete a server. A Composio install (store uninstall) also queues
 * deletion of its Composio accounts and sessions, the same cleanup as
 * Settings disconnect (connectors/rows.ts removeRowWithProviderCleanup). */
export const removeServer = mutation({
  args: { id: v.id("mcpServers") },
  handler: async (ctx, { id }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== userId) throw new Error("Server not found");
    await removeRowWithProviderCleanup(ctx, row, false);
    return null;
  },
});

// --- Internal helpers used by the action + stream path ----------------------

/** Fetch one server row (with ciphertext) for an owner check inside an action. */
export const getServerInternal = internalQuery({
  args: { id: v.id("mcpServers") },
  handler: async (ctx, { id }): Promise<Doc<"mcpServers"> | null> => {
    return await ctx.db.get(id);
  },
});

/** Most servers connectorHeaderCount reads. */
const HEADER_COUNT_SCAN_LIMIT = 5000;

/**
 * How many store installs still carry the connector header that
 * connectors/migrate:legacyRows removes. Read-only, for operators, and it
 * answers with a number only:
 *
 *   npx convex run mcpServers:connectorHeaderCount
 *
 * An `x-api-key` header a user typed for their own server or for a vendor's
 * listing isn't counted. An install whose listing has been removed is, since
 * nothing says which kind it was. `truncated` is true when there are more than
 * HEADER_COUNT_SCAN_LIMIT servers: the count then covers only the first ones.
 */
export const connectorHeaderCount = internalQuery({
  args: {},
  returns: v.object({ count: v.number(), truncated: v.boolean() }),
  handler: async (ctx) => {
    const rows = await ctx.db.query("mcpServers").take(HEADER_COUNT_SCAN_LIMIT + 1);
    let count = 0;
    for (const row of rows.slice(0, HEADER_COUNT_SCAN_LIMIT)) {
      if (!row.headers?.some((h) => h.key.toLowerCase() === "x-api-key")) continue;
      if (row.composio === undefined) {
        if (row.integrationId === undefined) continue;
        const listing = await ctx.db.get(row.integrationId);
        if (listing && !listing.composio) continue;
      }
      count += 1;
    }
    return { count, truncated: rows.length > HEADER_COUNT_SCAN_LIMIT };
  },
});

/**
 * Persist the outcome of a connection attempt for the settings UI.
 *
 * A success clears any standing re-auth flag: whatever was wrong with the
 * credential isn't wrong now, and a row still shouting "sign-in expired" while
 * the model happily calls its tools is worse than no warning at all.
 */
export const recordConnectionResult = internalMutation({
  args: {
    id: v.id("mcpServers"),
    ok: v.boolean(),
    error: v.optional(v.string()),
    at: v.number(),
    /** The failure was a rejected credential, not a passing glitch. */
    authExpired: v.optional(v.boolean()),
  },
  handler: async (ctx, { id, ok, error, at, authExpired }) => {
    const row = await ctx.db.get(id);
    if (!row) return null;
    await ctx.db.patch(id, {
      ...(ok ? { lastConnectedAt: at } : {}),
      lastError: ok ? undefined : (error ?? "Connection failed"),
      ...(ok
        ? { authExpiredAt: undefined }
        : authExpired
          ? { authExpiredAt: row.authExpiredAt ?? at }
          : {}),
      updatedAt: at,
    });
    return null;
  },
});

/**
 * Flag a server whose stored credential stopped being accepted.
 *
 * Called from the places that discover it in passing — a turn's OAuth refresh,
 * a dashboard's data binding — so the user finds out from the app rather than
 * from a page that renders nothing. Idempotent, and it keeps the FIRST time
 * the credential failed so "expired 3 days ago" stays true.
 *
 * `expectedRefreshTokenCipher` is the grant a provider just rejected. When
 * the row no longer holds that refresh token (a reconnect, or another turn's
 * refresh that rotated it, landed first), the rejection is about a grant
 * that is already gone and nothing is written. `expectedServerRevision`
 * (required) is the grant generation the failing use resolved: a reconnect
 * bumps authRevision, which is part of the revision, so a reconnect that
 * returned the same token value is never marked by an older failure. A call
 * without it (an older caller), or for an owner whose seat has ended, writes
 * nothing.
 */
export const markAuthExpired = internalMutation({
  args: {
    id: v.id("mcpServers"),
    reason: v.string(),
    at: v.number(),
    expectedRefreshTokenCipher: v.optional(v.string()),
    expectedServerRevision: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { id, reason, at, expectedRefreshTokenCipher, expectedServerRevision },
  ) => {
    const row = await ctx.db.get(id);
    if (!row || !expectedServerRevision) return null;
    if ((await mcpServerRevision(row)) !== expectedServerRevision) return null;
    if (!(await isStillAllowed(ctx, row.userId))) return null;
    if (
      expectedRefreshTokenCipher !== undefined &&
      !(await sameStoredRefreshToken(row.oauth?.refreshTokenCipher, expectedRefreshTokenCipher))
    ) {
      return null;
    }
    await ctx.db.patch(id, {
      authExpiredAt: row.authExpiredAt ?? at,
      lastError: reason.slice(0, 300),
      updatedAt: at,
    });
    return null;
  },
});

/**
 * Test a connection to an MCP server and list its tools. Accepts the URL and
 * headers currently in the form: a header with no `value` reuses the saved
 * secret for that key (so a masked, un-retyped value still works) when `id` is
 * given and the URL is the saved one. At another URL it has to be typed, and an
 * OAuth server has to be saved and reconnected first. Persists
 * `lastConnectedAt` / `lastError` when testing a saved server.
 * Paid-only — the feature is gated like web search / memory.
 */
export const testConnection = action({
  args: {
    id: v.optional(v.id("mcpServers")),
    url: v.string(),
    headers: v.optional(v.array(headerInputValidator)),
  },
  handler: async (
    ctx,
    { id, url, headers },
  ): Promise<{
    ok: boolean;
    toolCount: number;
    tools: { name: string; description?: string }[];
    error?: string;
  }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    const customerId = identity.subject;

    const autumnSecretKey = process.env.AUTUMN_SECRET_KEY;
    if (autumnSecretKey) {
      const autumn = new Autumn({ secretKey: autumnSecretKey });
      const paid = await isPaidCustomer({ autumn, customerId });
      if (!paid) throw new Error("MCP servers are a paid feature.");
    }

    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeUrl(url);
    } catch (error) {
      return {
        ok: false,
        toolCount: 0,
        tools: [],
        error: error instanceof Error ? error.message : "Invalid URL",
      };
    }

    let row: Doc<"mcpServers"> | null = null;
    if (id) {
      row = await ctx.runQuery(internal.mcpServers.getServerInternal, { id });
      if (!row || row.userId !== customerId) {
        throw new Error("Server not found");
      }
      if (row.composio !== undefined) {
        return { ok: false, toolCount: 0, tools: [], error: CONNECTOR_MESSAGE };
      }
    }

    const addressChanged = row !== null && normalizedUrl !== row.url;

    // Every outbound request below (the OAuth refresh POST and each MCP
    // request) asks the caller's access gate first. A member removed mid-test
    // sends nothing further, and a denial records no connection result and
    // no expired mark. A refresh that already succeeded before the denial
    // has still saved its new tokens (updateOAuthTokens).
    const access = accessGateFor(ctx, customerId);
    const accessEnded = {
      ok: false,
      toolCount: 0,
      tools: [],
      error: "Your FES AI access has ended.",
    };

    const resolved: McpHeader[] = [];
    if (row?.authMode === "oauth") {
      if (addressChanged) {
        return { ok: false, toolCount: 0, tools: [], error: RECONNECT_MESSAGE };
      }
      // OAuth server: test with the stored grant, refreshing if it's stale.
      const o = row.oauth;
      // The grant generation this test starts from (folds in authRevision).
      const startRevision = await mcpServerRevision(row);
      if (!o || (!o.accessTokenCipher && !o.refreshTokenCipher)) {
        return {
          ok: false,
          toolCount: 0,
          tools: [],
          error: "Not connected yet. Click Connect to sign in first.",
        };
      }
      try {
        const bearer = await resolveBearer(
          {
            accessToken: o.accessTokenCipher
              ? await decryptSecret(o.accessTokenCipher)
              : undefined,
            refreshToken: o.refreshTokenCipher
              ? await decryptSecret(o.refreshTokenCipher)
              : undefined,
            expiresAt: o.expiresAt,
            tokenEndpoint: o.tokenEndpoint,
            clientId: o.clientId,
            clientSecret: o.clientSecretCipher
              ? await decryptSecret(o.clientSecretCipher)
              : undefined,
            resource: o.resource,
            scope: o.scope,
          },
          async (tokens) => {
            const saved = await ctx.runMutation(internal.mcpOAuthFlow.updateOAuthTokens, {
              serverId: id!,
              accessTokenCipher: await encryptSecret(tokens.accessToken),
              refreshTokenCipher: tokens.refreshToken
                ? await encryptSecret(tokens.refreshToken)
                : undefined,
              expiresAt: tokens.expiresAt,
              expectedRefreshTokenCipher: o.refreshTokenCipher,
              expectedServerRevision: startRevision,
            });
            if (saved === "stale") throw new GrantChangedError();
          },
          { fetch: gatedFetch(access) },
        );
        if (bearer) resolved.push({ key: "Authorization", value: `Bearer ${bearer}` });
      } catch (error) {
        if (isAccessDenial(error)) return accessEnded;
        if (error instanceof TokenRequestUnknownError) {
          return {
            ok: false,
            toolCount: 0,
            tools: [],
            error: "Couldn't reach the sign-in server. Try again.",
          };
        }
        if (error instanceof GrantChangedError) {
          return {
            ok: false,
            toolCount: 0,
            tools: [],
            error: "This connection changed while it was being tested. Try again.",
          };
        }
        return {
          ok: false,
          toolCount: 0,
          tools: [],
          error:
            error instanceof Error
              ? `Sign-in expired: ${error.message}`
              : "Sign-in expired. Reconnect.",
        };
      }
    } else {
      // Headers mode: a provided value wins; an omitted one reuses the saved
      // ciphertext for the same key on the (owned) server being edited.
      const savedByKey = new Map(
        (row?.headers ?? []).map((h) => [h.key, h.valueCipher]),
      );
      for (const h of headers ?? []) {
        const key = h.key.trim();
        if (!key) continue;
        if (h.value !== undefined && h.value !== "") {
          resolved.push({ key, value: h.value });
        } else if (savedByKey.has(key)) {
          if (addressChanged) {
            return { ok: false, toolCount: 0, tools: [], error: retypeHeaderMessage(key) };
          }
          try {
            resolved.push({
              key,
              value: await decryptSecret(savedByKey.get(key)!),
            });
          } catch {
            // Skip a header we can't decrypt rather than failing the test.
          }
        }
      }
    }

    const at = Date.now();
    try {
      const tools = await mcpListTools(normalizedUrl, resolved, {
        beforeRequest: () => access.allowed(),
      });
      if (id) {
        await ctx.runMutation(internal.mcpServers.recordConnectionResult, {
          id,
          ok: true,
          at,
        });
      }
      return {
        ok: true,
        toolCount: tools.length,
        tools: tools.map((t) => ({
          name: t.name,
          ...(t.description ? { description: t.description } : {}),
        })),
      };
    } catch (error) {
      if (isAccessDenial(error)) return accessEnded;
      const message =
        error instanceof Error ? error.message : "Connection failed";
      if (id) {
        await ctx.runMutation(internal.mcpServers.recordConnectionResult, {
          id,
          ok: false,
          error: message,
          at,
        });
      }
      return { ok: false, toolCount: 0, tools: [], error: message };
    }
  },
});
