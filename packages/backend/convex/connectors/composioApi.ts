import { readTextCapped } from "../inference/urlSafety";
import { tagId } from "./categories";
import { signInName } from "./offered";

// A small typed client for Composio's REST v3.1 (https://docs.composio.dev/reference.md).
// Plain fetch instead of @composio/core: it runs in Convex's default runtime,
// keeps the bundle small, and tests swap `fetch` for a fake. Every response is
// parsed here, at the boundary, so callers work with typed values only.

export const COMPOSIO_API_BASE = "https://backend.composio.dev/api/v3.1";

/** The only origin the org key is ever sent to as an MCP header. */
const COMPOSIO_MCP_ORIGIN = "https://backend.composio.dev";
/** Session MCP URLs, plus the pre-session server URLs legacy rows still hold. */
const COMPOSIO_MCP_PATH_PREFIXES = ["/tool_router/", "/v3/mcp/"];

/**
 * Whether a row's URL is a Composio MCP endpoint, judged by exact origin and
 * path prefix. The org key rides on whatever URL passes, so a lookalike host,
 * another port, plain http or a REST path all fail.
 */
export function isComposioMcpUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.origin === COMPOSIO_MCP_ORIGIN &&
    !url.username &&
    !url.password &&
    COMPOSIO_MCP_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
  );
}

/** The org key, or null when this server has no Composio set up. */
export function composioApiKey(): string | null {
  const key = process.env.COMPOSIO_API_KEY?.trim();
  return key ? key : null;
}

/**
 * Composio's OAuth callback identity verifier
 * (https://docs.composio.dev/reference/api-reference/connected-accounts):
 * set COMPOSIO_CALLBACK_VERIFIER=on once the project's verifier URL points at
 * the app's /connectors/verify page. Composio then holds each connection
 * until the signed-in user redeems it, and the unauthenticated callback
 * stops finishing connections.
 */
export function callbackVerifierEnabled(): boolean {
  const flag = process.env.COMPOSIO_CALLBACK_VERIFIER?.trim().toLowerCase();
  return flag === "on" || flag === "true" || flag === "1";
}

export class ComposioNotConfiguredError extends Error {
  constructor() {
    super("Connectors are not set up on this server.");
  }
}

/** Token subjects Composio's revoke can report as killed. */
export const REVOKED_TOKENS = ["access_token", "refresh_token", "credential"] as const;
export type RevokedToken = (typeof REVOKED_TOKENS)[number];
export type RevokeResult = { confirmed: true; revokedTokens: RevokedToken[] } | { confirmed: false };

export class ComposioApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type ComposioSession = {
  sessionId: string;
  mcpUrl: string;
};

export type ComposioLink = {
  redirectUrl: string;
  connectedAccountId: string;
};

export type ComposioAccountStatus =
  | "INITIALIZING"
  | "INITIATED"
  | "ACTIVE"
  | "FAILED"
  | "EXPIRED"
  | "INACTIVE"
  | "REVOKED"
  | "UNKNOWN";

export type ComposioAccount = {
  id: string;
  toolkit: string;
  status: ComposioAccountStatus;
  /** The person typed in a key or a password, with no sign-in at a provider. */
  pastedKey: boolean;
  /** Who signed in, such as an email address or a username. Composio fills it
   *  in for the apps that say (https://docs.composio.dev/docs/authentication/manually-authenticating#identify-the-connected-account). */
  displayName?: string;
};

export type ComposioToolkit = {
  slug: string;
  name: string;
  description: string;
  logoUrl?: string;
  categories: string[];
  /** All its tags, as Composio's ids (categories.ts). */
  tags: string[];
  noAuth: boolean;
  managedAuth: boolean;
  /** How people connect it, in plain words (offered.ts). */
  signIn?: string;
  /** People can only sign in through an OAuth app registered with the provider,
   *  and Composio has none. We don't register one, so nobody can connect it. */
  needsOwnApp: boolean;
};

type Json = Record<string, unknown>;

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function obj(value: unknown): Json {
  return value !== null && typeof value === "object" ? (value as Json) : {};
}

/** The kinds of sign-in that go through an OAuth app registered with the
 *  provider. DCR_OAUTH isn't one: the provider makes the app by itself
 *  (https://docs.composio.dev/docs/apps-and-toolkits/provider-mcps). */
const OAUTH_APP_SCHEMES = new Set(["OAUTH1", "OAUTH2"]);

/** How people can sign in to a toolkit. The list of toolkits and a single one
 *  say it in different fields. */
function authSchemes(item: Json): string[] {
  const schemes = Array.isArray(item.auth_schemes)
    ? item.auth_schemes
    : Array.isArray(item.auth_config_details)
      ? item.auth_config_details.map((detail) => obj(detail).mode)
      : [];
  return upperCased(schemes);
}

function upperCased(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => str(entry)?.toUpperCase()).filter((entry) => entry !== undefined);
}

function parseToolkit(item: Json): ComposioToolkit | null {
  const slug = str(item.slug);
  if (!slug) return null;
  const meta = obj(item.meta);
  const categories = Array.isArray(meta.categories)
    ? meta.categories
        .map((c) => (typeof c === "string" ? c : str(obj(c).name)))
        .filter((c): c is string => Boolean(c))
        .slice(0, 3)
    : [];
  const tags = Array.isArray(meta.categories)
    ? meta.categories
        .map((c) => (typeof c === "string" ? c : (str(obj(c).id) ?? str(obj(c).name))))
        .filter((c): c is string => Boolean(c))
        .map(tagId)
    : [];
  const managed = upperCased(item.composio_managed_auth_schemes);
  const managedAuth = managed.length > 0;
  const schemes = authSchemes(item);
  const noAuth = item.no_auth === true || schemes.includes("NO_AUTH");
  // An OAuth app that nobody has registered lets nobody in.
  const working = schemes.filter((scheme) => !OAUTH_APP_SCHEMES.has(scheme) || managed.includes(scheme));
  return {
    slug,
    name: str(item.name) ?? slug,
    description: str(meta.description) ?? "",
    logoUrl: str(meta.logo),
    categories,
    tags,
    noAuth,
    managedAuth,
    signIn: signInName(working, noAuth),
    // Composio not saying how is no reason to refuse.
    needsOwnApp:
      !noAuth &&
      !managedAuth &&
      schemes.length > 0 &&
      working.length === 0,
  };
}

const MAX_NAME_LENGTH = 200;

/** The longest one request may take, its answer included. Convex runs few
 *  background jobs at once and chat replies are among them, so a request
 *  that never ended would keep them waiting. */
const REQUEST_TIMEOUT_MS = 20_000;

const ACCOUNT_STATUSES = new Set<ComposioAccountStatus>([
  "INITIALIZING",
  "INITIATED",
  "ACTIVE",
  "FAILED",
  "EXPIRED",
  "INACTIVE",
  "REVOKED",
]);

/** The `state.authScheme` of accounts made without a sign-in at a provider. A
 *  kind missing here counts as one that needs Composio's identity check.
 *  BILLCOM_AUTH and GOOGLE_SERVICE_ACCOUNT are left out because Composio's
 *  types give them an address to send the person to. */
const PASTED_KEY_SCHEMES = new Set([
  "API_KEY",
  "BASIC",
  "BASIC_WITH_JWT",
  "BEARER_TOKEN",
  "CALCOM_AUTH",
  "S2S_OAUTH2",
  "SERVICE_ACCOUNT",
]);

export function parseAccountStatus(value: unknown): ComposioAccountStatus {
  const status = str(value)?.toUpperCase() as ComposioAccountStatus | undefined;
  return status && ACCOUNT_STATUSES.has(status) ? status : "UNKNOWN";
}

export type SessionConfig = {
  userId: string;
  toolkit: string;
  authConfigId?: string;
  tools?: readonly string[];
  /**
   * Pin the session to exactly this connected account. Without it, Composio
   * picks the user's newest ACTIVE account for the toolkit at execution time.
   */
  connectedAccountId?: string;
};

/**
 * The direct-tools preset from https://docs.composio.dev/docs/sessions-via-mcp.md:
 * one MCP URL serving exactly one toolkit, no search or meta tools in front,
 * since Whirl's own mcp_list_tools gateway does discovery.
 *
 * Account pinning (`connected_accounts`, REST v3.1 field on
 * POST /tool_router/session; see
 * https://docs.composio.dev/docs/sessions/connections#account-selection and
 * https://docs.composio.dev/reference/api-reference/tool-router/postToolRouterSession):
 * a session that names an account for a toolkit "uses exactly that account
 * and never falls back to another one"
 * (https://docs.composio.dev/docs/authentication/session-cant-find-account).
 * A pinned session can't mint sign-in links for that toolkit: POST
 * /tool_router/session/{id}/link answers 400 when "a connected account is
 * already defined for this toolkit in the session configuration"
 * (https://docs.composio.dev/reference/api-reference/tool-router/postToolRouterSessionBySessionIdLink).
 * So links come from a separate, unpinned link session (flow.beginConnect)
 * whose MCP URL is never stored, and the row's execution session is always
 * created pinned (flow.pinSession).
 */
export function sessionBody(config: SessionConfig): Json {
  return {
    user_id: config.userId,
    toolkits: { enable: [config.toolkit] },
    ...(config.authConfigId
      ? { auth_configs: { [config.toolkit]: config.authConfigId } }
      : {}),
    ...(config.connectedAccountId
      ? { connected_accounts: { [config.toolkit]: [config.connectedAccountId] } }
      : {}),
    ...(config.tools && config.tools.length > 0
      ? { tools: { [config.toolkit]: { enable: config.tools } } }
      : {}),
    manage_connections: { enable: false },
    // Instant runs tools on Composio's own paid provider accounts, billed per
    // call to the org's balance with no per-session cap, and omitting the
    // field permits it (https://docs.composio.dev/docs/instant-tools). Off,
    // so a session only ever uses the user's own connection: pinned sessions
    // already never fall back to Instant, but no-auth and link sessions are
    // unpinned.
    instant: false,
    workbench: { enable: false },
    preload: { tools: "all" },
    search: { enable: false },
    execute: { enable_multi_execute: false },
  };
}

export function createComposioClient(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
) {
  /** One request; throws ComposioApiError on a non-2xx and a plain Error when
   *  Composio takes too long, else returns the HTTP status and the parsed body
   *  ({} when empty or not JSON). */
  async function request(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<{ status: number; json: Json }> {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let res: Response;
    let text: string;
    try {
      res = await fetchImpl(`${COMPOSIO_API_BASE}${path}`, {
        method: init?.method ?? "GET",
        headers: {
          "x-api-key": apiKey,
          ...(init?.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        // Our key goes to Composio only.
        redirect: "manual",
        signal,
      });
      text = await readTextCapped(res);
    } catch (error) {
      throw signal.aborted ? new Error("Composio didn't answer in time.") : error;
    }
    let json: Json = {};
    try {
      json = text ? obj(JSON.parse(text)) : {};
    } catch {
      // Non-JSON body: the status check below still speaks for it.
    }
    if (!res.ok) {
      const error = obj(json.error);
      const detail =
        str(error.message) ?? str(json.message) ?? `HTTP ${res.status}`;
      throw new ComposioApiError(`Composio said no: ${detail}`, res.status);
    }
    return { status: res.status, json };
  }

  async function call(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<Json> {
    return (await request(path, init)).json;
  }

  return {
    /**
     * Make an auth config that signs people in through Composio's own app and
     * asks for these permissions only
     * (https://docs.composio.dev/docs/authentication/controlling-scopes#set-scopes-with-composio-managed-auth).
     * Sessions only find the accounts of one that has the Tool Router flag
     * (https://docs.composio.dev/docs/authentication/session-cant-find-account).
     */
    async createAuthConfig(toolkit: string, scopes: string): Promise<string> {
      const json = await call("/auth_configs", {
        method: "POST",
        body: {
          toolkit: { slug: toolkit },
          auth_config: {
            type: "use_composio_managed_auth",
            name: `FES AI ${toolkit}`,
            credentials: { scopes },
            is_enabled_for_tool_router: true,
          },
        },
      });
      const id = str(obj(json.auth_config).id);
      if (!id) throw new ComposioApiError("Composio didn't return an auth config.", 502);
      return id;
    },

    async createSession(config: SessionConfig): Promise<ComposioSession> {
      const json = await call("/tool_router/session", {
        method: "POST",
        body: sessionBody(config),
      });
      const sessionId = str(json.session_id);
      const mcpUrl = str(obj(json.mcp).url);
      if (!sessionId || !mcpUrl) {
        throw new ComposioApiError("Composio didn't return a session.", 502);
      }
      return { sessionId, mcpUrl };
    },

    /**
     * Delete a session (DELETE /tool_router/session/{id},
     * https://docs.composio.dev/reference/api-reference/tool-router/deleteToolRouterSessionBySessionId),
     * so a superseded execution session's MCP URL stops working.
     */
    async deleteSession(sessionId: string): Promise<void> {
      await call(`/tool_router/session/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
      });
    },

    async createLink(
      sessionId: string,
      toolkit: string,
      callbackUrl: string,
    ): Promise<ComposioLink> {
      const json = await call(
        `/tool_router/session/${encodeURIComponent(sessionId)}/link`,
        { method: "POST", body: { toolkit, callback_url: callbackUrl } },
      );
      const redirectUrl = str(json.redirect_url);
      const connectedAccountId = str(json.connected_account_id);
      if (!redirectUrl || !connectedAccountId) {
        throw new ComposioApiError("Composio didn't return a connect link.", 502);
      }
      return { redirectUrl, connectedAccountId };
    },

    async getConnectedAccount(id: string): Promise<ComposioAccount> {
      const json = await call(
        `/connected_accounts/${encodeURIComponent(id)}`,
      );
      if (str(json.id) !== id) {
        throw new ComposioApiError("Composio didn't return the account.", 502);
      }
      const state = obj(json.state);
      return {
        id,
        toolkit: str(obj(json.toolkit).slug) ?? "",
        status: parseAccountStatus(json.status),
        pastedKey: PASTED_KEY_SCHEMES.has(str(state.authScheme) ?? ""),
        displayName: str(obj(state.val).displayName)?.slice(0, MAX_NAME_LENGTH),
      };
    },

    /**
     * Whether Composio lists this account as ACTIVE for this user and
     * toolkit, with neither it nor its auth config disabled. The documented
     * ownership check: the account response's own user_id is deprecated.
     */
    async isOwnedActiveAccount(params: {
      id: string;
      userId: string;
      toolkit: string;
    }): Promise<boolean> {
      const query = new URLSearchParams({
        connected_account_ids: params.id,
        user_ids: params.userId,
        toolkit_slugs: params.toolkit,
        statuses: "ACTIVE",
        limit: "1",
      });
      const json = await call(`/connected_accounts?${query}`);
      const items = Array.isArray(json.items) ? json.items.map(obj) : [];
      return items.some(
        (item) =>
          str(item.id) === params.id &&
          item.is_disabled !== true &&
          obj(item.auth_config).is_disabled !== true,
      );
    },

    /**
     * Redeem a verifier `session_uri` for the signed-in user. Composio
     * activates the connection only when `userId` owns it; a mismatch fails
     * the connection for good. The session is single-use.
     */
    async completeAuth(
      sessionUri: string,
      userId: string,
    ): Promise<{ connectedAccountId: string; toolkit: string }> {
      const json = await call("/connected_accounts/complete_auth", {
        method: "POST",
        body: { session_uri: sessionUri, user_id: userId },
      });
      const connectedAccountId = str(json.connected_account_id) ?? str(json.id);
      const toolkit = str(json.toolkit_slug) ?? str(obj(json.toolkit).slug);
      if (!connectedAccountId || !toolkit) {
        throw new ComposioApiError("Composio didn't confirm the connection.", 502);
      }
      return { connectedAccountId, toolkit };
    },

    /**
     * Revoke the account's grant at the provider:
     * POST /api/v3.1/connected_accounts/{id}/revoke
     * (https://docs.composio.dev/reference/api-reference/connected-accounts/postConnectedAccountsByNanoidRevoke).
     * The documented 200 body is `{ revoked_tokens: ("access_token" |
     * "refresh_token" | "credential")[], connected_account: { id, status:
     * "REVOKED" } }`; `revoked_tokens` lists what the provider killed on this
     * call and is empty when the account already was revoked. 400 when the
     * toolkit can't be revoked programmatically, 409 when the account isn't
     * in a revokable state. Composio's 2026-05-12 changelog: deleting an
     * account does NOT revoke it upstream, so revoke first, then delete.
     *
     * Only that exact answer confirms: HTTP 200 (not another 2xx), the
     * account echoed back is the one asked for, status REVOKED, and known
     * token names. Anything else (empty, not JSON, another or no account
     * id, no REVOKED status, unknown tokens) returns `confirmed: false`.
     */
    async revokeConnectedAccount(id: string): Promise<RevokeResult> {
      const { status: httpStatus, json } = await request(
        `/connected_accounts/${encodeURIComponent(id)}/revoke`,
        { method: "POST" },
      );
      const tokens = json.revoked_tokens;
      const account = obj(json.connected_account);
      if (
        httpStatus !== 200 ||
        str(account.id) !== id ||
        str(account.status) !== "REVOKED" ||
        !Array.isArray(tokens) ||
        !tokens.every((t): t is RevokedToken => REVOKED_TOKENS.includes(t as RevokedToken))
      ) {
        return { confirmed: false };
      }
      return { confirmed: true, revokedTokens: tokens };
    },

    /** Delete the account at Composio. It stops working through Composio
     * but is not revoked at the provider (see revokeConnectedAccount). */
    async deleteConnectedAccount(id: string): Promise<void> {
      await call(`/connected_accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    async getToolkit(slug: string): Promise<ComposioToolkit | null> {
      const json = await call(`/toolkits/${encodeURIComponent(slug)}`);
      return parseToolkit(json);
    },

    /** One page of Composio's own apps, most used first. */
    async listToolkits(params: {
      search?: string;
      limit: number;
      cursor?: string;
    }): Promise<{ toolkits: ComposioToolkit[]; nextCursor?: string }> {
      const query = new URLSearchParams({
        sort_by: "usage",
        type: "native",
        limit: String(params.limit),
      });
      if (params.search) query.set("search", params.search);
      if (params.cursor) query.set("cursor", params.cursor);
      const json = await call(`/toolkits?${query}`);
      // Read as an empty page, this would look like the end of the catalog.
      if (!Array.isArray(json.items)) throw new Error("Composio answered without a list of apps.");
      return {
        toolkits: json.items
          .map((item) => parseToolkit(obj(item)))
          .filter((t): t is ComposioToolkit => t !== null),
        nextCursor: str(json.next_cursor),
      };
    },
  };
}

export type ComposioClient = ReturnType<typeof createComposioClient>;

/** The client for this deployment, or a typed "not set up" error. */
export function requireComposioClient(): ComposioClient {
  const key = composioApiKey();
  if (!key) throw new ComposioNotConfiguredError();
  return createComposioClient(key);
}
