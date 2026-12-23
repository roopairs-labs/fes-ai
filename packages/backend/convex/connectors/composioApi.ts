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
};

export type ComposioToolkit = {
  slug: string;
  name: string;
  description: string;
  logoUrl?: string;
  categories: string[];
  noAuth: boolean;
  managedAuth: boolean;
};

type Json = Record<string, unknown>;

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function obj(value: unknown): Json {
  return value !== null && typeof value === "object" ? (value as Json) : {};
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
  const managed = item.composio_managed_auth_schemes;
  return {
    slug,
    name: str(item.name) ?? slug,
    description: str(meta.description) ?? "",
    logoUrl: str(meta.logo),
    categories,
    noAuth: item.no_auth === true,
    managedAuth: Array.isArray(managed) && managed.length > 0,
  };
}

const ACCOUNT_STATUSES = new Set<ComposioAccountStatus>([
  "INITIALIZING",
  "INITIATED",
  "ACTIVE",
  "FAILED",
  "EXPIRED",
  "INACTIVE",
  "REVOKED",
]);

export function parseAccountStatus(value: unknown): ComposioAccountStatus {
  const status = str(value)?.toUpperCase() as ComposioAccountStatus | undefined;
  return status && ACCOUNT_STATUSES.has(status) ? status : "UNKNOWN";
}

export type SessionConfig = {
  userId: string;
  toolkit: string;
  authConfigId?: string;
  tools?: string[];
};

/**
 * The direct-tools preset from https://docs.composio.dev/docs/sessions-via-mcp.md:
 * one MCP URL serving exactly one toolkit, no search or meta tools in front,
 * since Whirl's own mcp_list_tools gateway does discovery.
 */
export function sessionBody(config: SessionConfig): Json {
  return {
    user_id: config.userId,
    toolkits: { enable: [config.toolkit] },
    ...(config.authConfigId
      ? { auth_configs: { [config.toolkit]: config.authConfigId } }
      : {}),
    ...(config.tools && config.tools.length > 0
      ? { tools: { [config.toolkit]: { enable: config.tools } } }
      : {}),
    manage_connections: { enable: false },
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
  async function call(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<Json> {
    const res = await fetchImpl(`${COMPOSIO_API_BASE}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        "x-api-key": apiKey,
        ...(init?.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const text = await res.text();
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
    return json;
  }

  return {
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
      return {
        id: str(json.id) ?? id,
        toolkit: str(obj(json.toolkit).slug) ?? "",
        status: parseAccountStatus(json.status),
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

    /** Delete the account at Composio; `revoke` also revokes it upstream. */
    async deleteConnectedAccount(id: string, revoke: boolean): Promise<void> {
      const query = revoke ? "?revoke_on_delete=true" : "";
      await call(`/connected_accounts/${encodeURIComponent(id)}${query}`, {
        method: "DELETE",
      });
    },

    async getToolkit(slug: string): Promise<ComposioToolkit | null> {
      const json = await call(`/toolkits/${encodeURIComponent(slug)}`);
      return parseToolkit(json);
    },

    async listToolkits(params: {
      search?: string;
      limit: number;
    }): Promise<ComposioToolkit[]> {
      const query = new URLSearchParams({
        sort_by: "usage",
        limit: String(params.limit),
      });
      if (params.search) query.set("search", params.search);
      const json = await call(`/toolkits?${query}`);
      const items = Array.isArray(json.items) ? json.items : [];
      return items
        .map((item) => parseToolkit(obj(item)))
        .filter((t): t is ComposioToolkit => t !== null);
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
