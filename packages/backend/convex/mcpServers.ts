import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { mcpServerRevision } from "./agentKit/binding";
import { decryptSecret, encryptSecret } from "./inference/crypto";
import { aiOffSentence } from "./connectedApps/aiOff";
import { renewalSaysAiOff } from "./connectedApps/aiOffAnswer";
import { hasCapabilityAccess } from "./billing/entitlements";
import { reviewedListing } from "./integrationListing";
import { serverCapability, type ServerCapability } from "./integrationRegistry/serverIdentity";
import { McpCallRefusedError, mcpListTools, type McpHeader } from "./inference/mcp";
import {
  describeMcpFailure,
  diagnosticFromThrownError,
  isAuthFailure,
  type McpFailureDiagnostic,
  readMcpFailure,
} from "./inference/mcpDiagnostics";
import {
  GrantChangedError,
  resolveBearer,
  sameStoredRefreshToken,
  TokenRequestRejectedError,
  TokenRequestUnknownError,
} from "./inference/mcpOAuth";
import { assertSafeFetchUrl } from "./inference/urlSafety";
import { isTransientStatus } from "./outbound/call";
import { closeOAuthFlows } from "./mcpOAuthFlow";
import { accessGateFor, gatedFetch, isAccessDenial } from "./membership/accessGate";
import { action, isStillAllowed, mutation, query } from "./membership/guard";
import { removeRowWithProviderCleanup } from "./connectors/rows";
import { connectionCheck } from "./connectors/stillConnected";
import { refuseWhenTurnedOff } from "./workspaceModules";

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
// What fits in a header (RFC 9110, section 5). Anything else fails while the
// request is built, before it's sent.
const HEADER_NAME = /^[\w!#$%&'*+.^`|~-]+$/;
export const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;
// The request sets these. One typed by hand names another site or cuts the
// request short.
const REQUEST_HEADERS = new Set(["host", "content-length"]);

const SERVER_GONE_MESSAGE = "That server doesn't exist anymore.";
const SIGN_IN_EXPIRED = "The sign-in to this server expired. Connect it again.";
const missingValueMessage = (key: string) => `Enter a value for "${key}".`;
// A saved header value or sign-in belongs to the exact address it was saved
// for. Testing or saving another address asks for it again.
const retypeHeaderMessage = (key: string) =>
  `Enter the value for "${key}" again. A saved value only goes to the address it was saved for.`;
const RECONNECT_MESSAGE =
  "Save the new address, then connect again. A sign-in only works at the address it was made for.";
// A connector's URL is the session Composio minted and its key is attached at
// call time; neither is the user's to edit or test here.
const CONNECTOR_MESSAGE =
  "This app manages its own address and sign-in. Reconnect it from Integrations instead.";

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
  capability: ServerCapability;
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

/** Whether a row came from the store or Connectors, not typed in by hand. */
const isFromStore = (row: Doc<"mcpServers">) =>
  row.integrationId !== undefined || row.composio !== undefined;

/** Whether a server only said no to one tool call. The connection works then:
 *  a chat lists the tools before it calls one. */
const refusedOneCall = (failure: McpFailureDiagnostic) =>
  failure.operation !== "tools/list" &&
  !failure.stage &&
  failure.code !== "TIMEOUT" &&
  failure.code !== "CONNECTION_ERROR" &&
  !isTransientStatus(failure.status ?? 0) &&
  !isAuthFailure(failure);

/** A failure as a sentence for the person whose row it is. */
function describeForRow(row: Doc<"mcpServers">, failure: McpFailureDiagnostic): string {
  const ownUrl = !isFromStore(row);
  return describeMcpFailure(failure, {
    credential:
      !ownUrl || row.authMode === "oauth" ? "sign-in" : row.headers?.length ? "key" : "none",
    ownUrl,
  });
}

function toView(row: Doc<"mcpServers">, storeUrl?: string): ServerView {
  return {
    id: row._id,
    name: row.name,
    url: row.url,
    enabled: row.enabled,
    // Composio connectors have their own list, apart from the hand-added
    // servers.
    fromStore: isFromStore(row),
    capability: serverCapability({ url: row.url, fromComposio: row.composio !== undefined, storeUrl }),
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
    throw new ConvexError("That URL is too long.");
  }
  if (!/^https:\/\//i.test(url)) {
    throw new ConvexError("Enter a full https:// URL for the server.");
  }
  // Requires https and rejects internal hosts — secrets ride on this URL, and
  // we fetch it server-side, so plain http / private hosts aren't allowed.
  let parsed: URL;
  try {
    parsed = assertSafeFetchUrl(url);
  } catch (error) {
    throw new ConvexError(error instanceof Error ? error.message : "That URL can't be used.");
  }
  // Header values are encrypted when they're saved. The URL isn't.
  if (parsed.username || parsed.password) {
    throw new ConvexError(
      "Take the username and password out of the URL. Use a header for them instead.",
    );
  }
  return url;
}

function normalizeName(raw: string): string {
  const name = raw.trim().slice(0, MAX_NAME_LENGTH);
  if (!name) throw new ConvexError("Give the server a name.");
  return name;
}

/** Whether a chat can't tell two names apart: it asks for a server by name, in
 *  any capitals. */
const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** Throws when one of these rows has the name. Of two with one name, a chat
 *  uses the older for as long as that one works. */
function assertNameFree(name: string, rows: Doc<"mcpServers">[]) {
  const taken = rows.find((row) => sameName(row.name, name));
  if (!taken) return;
  throw new ConvexError(
    isFromStore(taken)
      ? `You already have an app called ${taken.name}. Pick another name for this server.`
      : `You already have a server called ${taken.name}. Rename that one, or pick another name.`,
  );
}

/** Why a header can't be sent as typed, or null when it can. */
function headerProblem({ key, value = "" }: HeaderInput): string | null {
  if (!key) return "Give each header a name.";
  if (key.length > MAX_HEADER_KEY_LENGTH) return "A header name is too long.";
  if (!HEADER_NAME.test(key)) {
    return `"${key}" can't be a header name. Use letters, numbers and dashes.`;
  }
  if (REQUEST_HEADERS.has(key.toLowerCase())) {
    return `"${key}" is set for you, so it can't be added here.`;
  }
  if (value.length > MAX_HEADER_VALUE_LENGTH) return "A header value is too long.";
  if (value && !HEADER_VALUE.test(value)) {
    return `The value for "${key}" has a character that can't be sent, such as "…" or a line break. Copy it again.`;
  }
  return null;
}

/** The headers from the form, trimmed and without its empty rows. Throws with
 *  the reason when one can't be sent, or is there twice. */
function normalizeHeaders(input: HeaderInput[]): HeaderInput[] {
  const headers = input
    .map((h) => ({ key: h.key.trim(), value: h.value?.trim() || undefined }))
    .filter((h) => h.key || h.value)
    .slice(0, MAX_HEADERS_PER_SERVER);
  const seen = new Set<string>();
  for (const header of headers) {
    const problem = headerProblem(header);
    if (problem) throw new ConvexError(problem);
    const name = header.key.toLowerCase();
    if (seen.has(name)) throw new ConvexError(`"${header.key}" is in the list twice. Keep one.`);
    seen.add(name);
  }
  return headers;
}

/** Whether these are the headers a row has: the same names, and no new value. */
function sameHeaders(row: Doc<"mcpServers">, headers: HeaderInput[]): boolean {
  const saved = new Set((row.headers ?? []).map(({ key }) => key));
  return (
    headers.length === saved.size && headers.every(({ key, value }) => !value && saved.has(key))
  );
}

/** The same headers, with a value left out where it's the saved one typed again. */
async function leaveOutSavedValues(
  row: Doc<"mcpServers">,
  headers: HeaderInput[],
): Promise<HeaderInput[]> {
  const savedByKey = new Map((row.headers ?? []).map((h) => [h.key, h.valueCipher]));
  return await Promise.all(
    headers.map(async ({ key, value }) => {
      const cipher = savedByKey.get(key);
      if (!value || !cipher) return { key, value };
      // One that can't be read back isn't known to be the same.
      const saved = await decryptSecret(cipher).catch(() => undefined);
      return { key, value: value === saved ? undefined : value };
    }),
  );
}

/**
 * Build the stored header rows from client input, encrypting any newly supplied
 * value and reusing the existing ciphertext (matched by key) when the value was
 * left blank — so editing a server without re-typing a secret keeps it. A blank
 * one is refused at a new address (`addressChanged`), or with nothing saved
 * under its name.
 */
async function buildHeaderRows(
  input: HeaderInput[] | undefined,
  existing: Doc<"mcpServers">["headers"],
  addressChanged = false,
): Promise<{ key: string; valueCipher: string }[]> {
  if (!input) return existing ?? [];
  const existingByKey = new Map(
    (existing ?? []).map((h) => [h.key, h.valueCipher]),
  );

  const rows: { key: string; valueCipher: string }[] = [];
  for (const { key, value } of normalizeHeaders(input)) {
    if (value) {
      rows.push({ key, valueCipher: await encryptSecret(value) });
      continue;
    }
    const prior = existingByKey.get(key);
    if (!prior) throw new ConvexError(missingValueMessage(key));
    if (addressChanged) throw new ConvexError(retypeHeaderMessage(key));
    rows.push({ key, valueCipher: prior });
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
    return Promise.all(rows.sort((a, b) => a.createdAt - b.createdAt).map(async (row) =>
      toView(row, (await reviewedListing(ctx, row.integrationId))?.mcpUrl),
    ));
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
    await refuseWhenTurnedOff(ctx, userId, "integrations");
    const existing = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(MAX_MCP_SERVERS_PER_USER);
    if (existing.length >= MAX_MCP_SERVERS_PER_USER) {
      throw new ConvexError(SERVER_LIMIT_MESSAGE);
    }
    const newName = normalizeName(name);
    assertNameFree(newName, existing);

    const mode = authMode ?? "headers";
    const now = Date.now();
    const id = await ctx.db.insert("mcpServers", {
      userId,
      name: newName,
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
    await refuseWhenTurnedOff(ctx, userId, "integrations");
    const row = await ctx.db.get(id);
    if (!row || row.userId !== userId) throw new ConvexError(SERVER_GONE_MESSAGE);
    if (row.composio !== undefined && (url !== undefined || headers !== undefined)) {
      throw new ConvexError(CONNECTOR_MESSAGE);
    }

    const nextName = name !== undefined ? normalizeName(name) : undefined;
    // Only a new name is checked, so two that share one can still be edited.
    if (nextName !== undefined && !sameName(nextName, row.name)) {
      const rows = await ctx.db
        .query("mcpServers")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .take(MAX_MCP_SERVERS_PER_USER);
      assertNameFree(nextName, rows);
    }

    // The form sends the URL with every edit. One that stays the same isn't
    // checked again, so a stricter check never blocks a rename.
    const nextUrl =
      url !== undefined && url.trim() !== row.url ? normalizeUrl(url) : undefined;
    const urlChanged = nextUrl !== undefined;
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
    const connectionChanged =
      urlChanged ||
      (row.authMode !== "oauth" &&
        headers !== undefined &&
        !sameHeaders(row, normalizeHeaders(headers)));

    await ctx.db.patch(id, {
      ...(nextName !== undefined ? { name: nextName } : {}),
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
          }
        : {}),
      // How the old address or key did says nothing about the new one.
      ...(connectionChanged
        ? { lastConnectedAt: undefined, lastError: undefined, authExpiredAt: undefined }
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
    if (enabled) await refuseWhenTurnedOff(ctx, userId, "integrations");
    const row = await ctx.db.get(id);
    if (!row || row.userId !== userId) throw new ConvexError(SERVER_GONE_MESSAGE);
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
    if (!row || row.userId !== userId) throw new ConvexError(SERVER_GONE_MESSAGE);
    await closeOAuthFlows(ctx, id);
    await removeRowWithProviderCleanup(ctx, row, false);
    return null;
  },
});

// --- Internal helpers used by the action + stream path ----------------------

/** Read the server and its approved Store endpoint in the same snapshot. */
export const getServerInternal = internalQuery({
  args: { id: v.id("mcpServers") },
  handler: async (ctx, { id }): Promise<{ row: Doc<"mcpServers">; storeUrl?: string } | null> => {
    const row = await ctx.db.get(id);
    if (!row) return null;
    const listing = await reviewedListing(ctx, row.integrationId);
    return { row, storeUrl: listing?.mcpUrl };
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
    /** One of its tools ran, which is more than listing them. */
    toolRan: v.optional(v.boolean()),
    /** What was tried. The outcome is dropped if the server was edited since. */
    expectedServerRevision: v.optional(v.string()),
  },
  handler: async (ctx, { id, ok, error, at, authExpired, toolRan, expectedServerRevision }) => {
    const row = await ctx.db.get(id);
    if (!row || !(await isStillAllowed(ctx, row.userId))) return null;
    if (expectedServerRevision && (await mcpServerRevision(row)) !== expectedServerRevision) {
      return null;
    }
    // Composio lists an app's tools with FES AI's own key. Only a call shows
    // that the person's sign-in works again.
    if (ok && row.composio && row.authExpiredAt !== undefined && !toolRan) return null;
    const failure = ok ? undefined : readMcpFailure(error ?? "");
    // The chat itself shows a call that didn't work.
    if (failure && refusedOneCall(failure)) return null;
    await ctx.db.patch(id, {
      ...(ok ? { lastConnectedAt: at } : {}),
      lastError: ok
        ? undefined
        : failure
          ? describeForRow(row, failure)
          : (error ?? "Couldn't connect."),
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
    await refuseWhenTurnedOff(ctx, customerId, "integrations");

    let row: Doc<"mcpServers"> | null = null;
    let storeUrl: string | undefined;
    if (id) {
      const saved = await ctx.runQuery(internal.mcpServers.getServerInternal, { id });
      if (!saved || saved.row.userId !== customerId) {
        throw new ConvexError(SERVER_GONE_MESSAGE);
      }
      ({ row, storeUrl } = saved);
    }
    if (row?.composio !== undefined) {
      return { ok: false, toolCount: 0, tools: [], error: CONNECTOR_MESSAGE };
    }

    const normalizedUrl = url.trim() === row?.url ? row.url : normalizeUrl(url);
    const capability = serverCapability({ url: normalizedUrl, storeUrl });
    if (!(await hasCapabilityAccess(ctx, customerId, capability))) {
      throw new ConvexError(capability === "connectedApps"
        ? "Connected apps are available on paid plans."
        : "Custom MCP servers are available on paid plans.");
    }
    const addressChanged = row !== null && normalizedUrl !== row.url;
    const typed = normalizeHeaders(headers ?? []);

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
        if (renewalSaysAiOff(row.url, error)) {
          return { ok: false, toolCount: 0, tools: [], error: aiOffSentence(row.name) };
        }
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
        // Only the server's own no says the sign-in is over.
        const expired = error instanceof TokenRequestRejectedError;
        if (expired) {
          await ctx.runMutation(internal.mcpServers.markAuthExpired, {
            id: row._id,
            reason: SIGN_IN_EXPIRED,
            at: Date.now(),
            expectedRefreshTokenCipher: o.refreshTokenCipher,
            expectedServerRevision: startRevision,
          });
        }
        return {
          ok: false,
          toolCount: 0,
          tools: [],
          error: expired ? SIGN_IN_EXPIRED : "Couldn't use the saved sign-in. Try again.",
        };
      }
    } else {
      // Headers mode: a provided value wins; an omitted one reuses the saved
      // ciphertext for the same key on the (owned) server being edited.
      const savedByKey = new Map(
        (row?.headers ?? []).map((h) => [h.key, h.valueCipher]),
      );
      for (const { key, value } of typed) {
        if (value) {
          resolved.push({ key, value });
          continue;
        }
        const saved = savedByKey.get(key);
        if (!saved) throw new ConvexError(missingValueMessage(key));
        if (addressChanged) {
          return { ok: false, toolCount: 0, tools: [], error: retypeHeaderMessage(key) };
        }
        try {
          resolved.push({ key, value: await decryptSecret(saved) });
        } catch {
          // Skip a header we can't decrypt rather than failing the test.
        }
      }
    }

    const mayUse = connectionCheck(ctx, access, customerId);
    const tested = { id: row?._id, name: row?.name ?? normalizedUrl };
    const at = Date.now();
    /** Keeps the outcome on the row, if this tested what is saved there. */
    const keep = async (outcome: { ok: boolean; error?: string; authExpired?: boolean }) => {
      if (!row || addressChanged) return;
      if (row.authMode !== "oauth" && !sameHeaders(row, await leaveOutSavedValues(row, typed))) {
        return;
      }
      await ctx.runMutation(internal.mcpServers.recordConnectionResult, {
        id: row._id,
        at,
        expectedServerRevision: await mcpServerRevision(row),
        ...outcome,
      });
    };
    try {
      const tools = await mcpListTools(normalizedUrl, resolved, {
        beforeRequest: () => mayUse(tested),
      });
      await keep({ ok: true });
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
      if (error instanceof McpCallRefusedError) {
        return { ok: false, toolCount: 0, tools: [], error: SERVER_GONE_MESSAGE };
      }
      const failure = diagnosticFromThrownError("tools/list", error);
      const message = describeMcpFailure(failure, {
        credential:
          row?.authMode === "oauth" ? "sign-in" : resolved.length > 0 ? "key" : "none",
        ownUrl: row === null || !isFromStore(row),
      });
      await keep({ ok: false, error: message, authExpired: isAuthFailure(failure) });
      return { ok: false, toolCount: 0, tools: [], error: message };
    }
  },
});
