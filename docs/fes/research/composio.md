# Composio for FES AI connectors

Research only, 22 Dec 2026. Labels: **[docs]** = read on docs.composio.dev, composio.dev or GitHub/npm today. **[code]** = read in this repo. **[inferred]** = my reading, not stated anywhere.

## TL;DR

- Whirl already ships a Composio integration **[code]**: `packages/backend/convex/composio.ts`, the install and connect flow in `integrationStore.ts`, and the `/composio/oauth/callback` route in `http.ts`. An admin picks toolkits in the console. Each pick creates a Composio-managed auth config and a single-toolkit MCP server (`POST /api/v3/mcp/servers`). Each user's install becomes an `mcpServers` row with URL `...?user_id=<clerk subject>` plus our org key as an encrypted `x-api-key` header. The existing `mcp_list_tools` / `mcp_call_tool` gateway then runs it.
- That path is now legacy. REST v3.1 is current and v3.0 is frozen but still supported. Composio says to use **sessions** for new work. `composio.mcp.generate()` warns about a deprecated query parameter **[docs]** (https://docs.composio.dev/llms.txt, https://docs.composio.dev/docs/migration-guide/mcp-servers-to-sessions.md).
- Recommendation: keep Whirl's pipeline and swap the Composio half to v3.1 sessions. Give each connected toolkit its own **direct-tools session**, so one Settings connector stays one `mcpServers` row with one MCP URL. FES industry connectors stay our own MCP servers.

## 1. SDK, API and core objects

- TypeScript SDK `@composio/core`, latest **0.36.0** (17 Dec 2026). A new Convex component `@composio/convex` is at **0.1.1** and was first published 3 Dec 2026 **[docs]** (npm registry). The CLI is at 0.6.9 **[docs]** (GitHub releases atom). The repo is MIT **[docs]**. Whirl uses raw `fetch` against `https://backend.composio.dev/api/v3`, not the SDK **[code]**.
- REST: `https://backend.composio.dev/api/v3.1` is current. v3 is frozen, with pinned toolkit versions **[docs]**.
- Objects **[docs]** (https://docs.composio.dev/docs/sessions.md, /docs/authentication.md):
  - **Toolkit** = one app (`gmail`). **Tool** = one action (`GMAIL_FETCH_EMAILS`).
  - **Auth config** (`ac_…`) = how a toolkit authenticates for all users: method, scopes, and managed or own credentials. The old name was "integration".
  - **Connected account** (`ca_…`) = one user's credentials under a `user_id`. A user can have several per toolkit. The old name was "connection".
  - **User** = a `user_id` string we choose. The old name was "entity".
  - **Session** (the "Tool Router" API, `/api/v3.1/tool_router/session`) = per-user scope for tools, auth and execution state. It exposes meta tools: `COMPOSIO_SEARCH_TOOLS`, `COMPOSIO_MULTI_EXECUTE_TOOL`, `COMPOSIO_MANAGE_CONNECTIONS`, workbench and bash.
  - **Triggers** = events delivered to our webhook.
  - **Legacy MCP servers** (`composio.mcp.create/generate`): the docs now say "for most use cases, use a regular session instead" (https://docs.composio.dev/docs/single-toolkit-mcp.md).
- Rube (consumer MCP) was deprecated in April-May 2026 per the prior notes, not re-verified. Composio Connect / "For You" is consumer-only **[docs]**.
- **Per-user MCP URL for Whirl:** create a session with `mcp: true` and read `session.mcp.url` and `session.mcp.headers` (`x-api-key`) **[docs]** (https://docs.composio.dev/docs/sessions-via-mcp.md). Use the URL exactly as returned and don't build it by hand **[docs]**. Add the direct-tools preset (`toolkits`, `tools.enable`, `search`, `manage_connections` and `workbench` off, `preload: all`) and you get "one MCP URL that serves exactly the tools you list." That matches Whirl's one-server-per-integration model **[docs]**. Sessions persist and don't expire, so store `session_id` and reuse it **[docs]** (https://docs.composio.dev/examples/harness-integration.md).

## 2. Multi-tenant connect flow

1. **Catalog:** call `GET /api/v3.1/toolkits?limit=&cursor=&category=&sort_by=usage`. Each item has `logo`, `categories`, `no_auth` and `composio_managed_auth_schemes`. `GET /toolkits/categories` lists categories. A filter selects `native | custom | all` provenance **[docs]** (https://docs.composio.dev/reference/api-reference/toolkits/getToolkits.md). Whirl already parses these fields from v3 **[code]**.
2. **Start:** create or reuse the user's session, then call `POST /tool_router/session/{id}/link {toolkit, callback_url}` (SDK `session.authorize(slug, {callbackUrl})`). It returns `redirect_url` (`https://connect.composio.dev/link/ln_…`) and `connected_account_id` **[docs]** (https://docs.composio.dev/docs/authentication/manually-authenticating.md). Whirl currently uses `POST /api/v3/connected_accounts/link {auth_config_id, user_id, callback_url}`, which is still listed in v3.1 **[docs][code]**.
3. **Callback:** Composio appends `status=success|failed&connected_account_id=…` to our URL. The docs say the query is "not proof of ownership." Match it to the attempt stored on the server and to the signed-in user **[docs]**.
4. **Status:** `GET /api/v3.1/connected_accounts/{id}` returns `ACTIVE`, `INITIATED`, `FAILED`, `EXPIRED`, `INACTIVE` or `REVOKED`. `session.toolkits()` merges the catalog with this user's connection state **[docs]**. Don't block a Convex action waiting for OAuth, because it can take longer than the action time limit **[docs]** (https://docs.composio.dev/docs/providers/convex.md).
5. **Disconnect:** `DELETE /api/v3.1/connected_accounts/{id}`, plus `POST …/{id}/revoke` to revoke at the provider **[docs]** (https://docs.composio.dev/reference/api-reference/connected-accounts.md).

**Managed vs own OAuth app** **[docs]** (https://docs.composio.dev/docs/authentication/custom-app-vs-managed-app.md, /white-labeling-authentication.md):
- Managed apps need zero setup and work in production. Their provider quota is shared with other Composio customers, and Composio adds per-org managed-app limits (429, code 7800).
- Our own app gives our name on the consent screen, custom scopes, dedicated quota and faster polling triggers.
- Moving later means every user reconnects once.
- The hosted Connect Link can carry our logo and name on every plan. Consent still passes through `connect.composio.dev` and `backend.composio.dev/.../auth/callback`, so Composio's domain can't be fully hidden.
- API-key toolkits use the same Connect Link: the user types the key on Composio's hosted page. Some OAuth toolkits have no managed app and need our own app.

## 3. Calling tools

- **MCP URL (fits Whirl):** the gateway calls `tools/list` and `tools/call` on the session URL with `x-api-key` **[code][docs]**. SDK hooks and local tools don't run over MCP **[docs]**. Whirl's gateway is its own interception point, so the loss is small **[inferred]**.
- **SDK/REST:** `session.execute(slug, args)`. The `user_id` goes on the session, not on each call. `composio.tools.execute(slug, {userId})` is "direct execution," a legacy path that is still supported **[docs]**. On current Pro pricing, direct execution outside a session costs an extra $0.0001 per call after 10K a month **[docs]** (https://composio.dev/pricing/platform). Whether Whirl's legacy MCP-server path counts as "direct" is not stated anywhere I found.
- **Schemas:** `GET /api/v3.1/tools?toolkit_slug=` or `GET /tool_router/session/{id}/tools` (paginated, `limit=500` in examples), or MCP `tools/list` **[docs]**. Cache them, because rate limits count every API call **[docs]**.
- **Tool count:** Composio doesn't publish a cap. Whirl caps 40 tools per server (`MAX_MCP_TOOLS`, `MAX_TOOLS_PER_EXTENSION`) and already retries when Composio rejects a slug **[code]**.
- **Discovery:** `COMPOSIO_SEARCH_TOOLS` is a meta tool, and tool searches are free **[docs]**. Whirl already has its own discovery (`mcp_list_tools`), so turn Composio search off **[inferred]**.
- **Latency:** not published **[docs: absent]**. Expect one extra hop (Convex to Composio to provider) on every call, and measure it before launch **[inferred]**.

## 4. Custom toolkits

- **Custom MCP toolkits:** `POST /api/v3.1/custom/toolkits {name, mcp_url, auth_schemes: NO_AUTH|API_KEY|DCR_OAUTH, user_id: "all"|<user>}` returns a `CUSTOM_*` slug. Composio syncs its tools, and they show up in sessions next to the catalog. `mcp_url`, `auth_schemes` and `user_id` can't change after creation. Per-user private toolkits need Pro (403 on Hobby) **[docs]** (https://docs.composio.dev/docs/extending-sessions/custom-mcp.md).
- **Local tools** (`experimental.localTools`) run in our process and do **not** work over MCP **[docs]**.
- **Recommendation [inferred]:** keep FES connectors (FES Directory MCP, OEM locators, portals) as our own `mcpServers` rows. Routing them through Composio bills every call, sends FES data through a third party and adds a hop. Settings can still list both side by side.

## 5. Pricing, limits, open-source keys

- **Current Platform plans [docs]** (https://composio.dev/pricing/platform):
  - **Hobby $0:** 100K tool calls a month (up to 20K on managed apps), 50K trigger events, 2,000 API requests a minute, hard cap with no card.
  - **Pro $29 a month:** 10K requests a minute, then $0.0003 per call. Each extra managed-app connection costs $0.10 one time after 1K. Advanced white-label costs $0.30 per connection.
  - Meta tools and tool searches are free.
- **Announced changes from 1 Feb 2027 [docs]** (https://composio.dev/pricing/platform/new):
  - Hobby: 100K calls, 5 active projects, 10 custom MCP servers.
  - Pro $29: 200K calls, then $0.001 per call. 100K events, then $0.003 per event. 20 active projects.
  - White-labeling becomes a paid Business Pack add-on.
  - Startup program: $10K credits and 6 months of Pro.
- Rate limits are per organization, with `X-RateLimit-*` and `Retry-After` headers **[docs]** (https://docs.composio.dev/reference/rate-limits.md).
- **Whose key:**
  - Whirl reads `COMPOSIO_API_KEY` from the Convex deployment env **[code]**, so each self-hoster already brings their own project key. Their users' connections live in their Composio project **[inferred]**.
  - Our hosted FES AI uses our key. A project key "can act for any user in the project" **[docs]**, so it must never leave the backend.
  - A per-end-user Composio key has no documented pattern **[inferred]**. Terms on redistribution not checked **[unverified]**.

## 6. Security

- **Token custody [docs]** (https://docs.composio.dev/docs/security/token-custody.md):
  - Provider tokens live at Composio, encrypted with AES-256-GCM, and are refreshed server-side.
  - API reads redact credentials, and tokens can't be exported.
  - Accounts are isolated by project and then by `user_id`.
  - Enterprise BYOC and customer-managed keys exist.
- **What we store:** `user_id` (Clerk subject, which is stable), `session_id`, `connected_account_id`, status and the auth config id. No tokens **[docs][inferred]**.
- **Our backend owns identity [docs]:** derive `user_id` on the server, never from the browser or the model.
- **Callback identity verification [docs]:** a project verifier URL makes Composio hold each OAuth connection until our server posts `session_uri` and `user_id` to `/connected_accounts/complete_auth`. This defends against OAuth session fixation. Whirl's callback checks only that the stored account is `ACTIVE` **[code]**, so turn this on. (Done: production has it on, read in the dashboards on December 27, 2026.)
- **Webhooks [docs]:**
  - One subscription per project, with a signing secret (`composio.triggers.verifyWebhook`).
  - Events include `composio.connected_account.expired`, `.activated`, `composio.trigger.message` and `composio.trigger.disabled`.
  - Use `expired` to show "Reconnect."
- **Whirl risk [code][inferred]:** every install row stores a copy of the org key as ciphertext. Rotating the key means rewriting every row. Inject the header from env when the request is resolved instead.

## 7. Recommended design for Whirl/Convex

Keep `integrations` (admin-curated listings) and `mcpServers` (user installs). Change only the Composio half:

| # | Piece | What it does |
|-|-|-|
| 1 | `integrations.composio` (extend) | `{slug, authConfigId, authKind: managed\|own_oauth\|api_key, allowedTools[], noAuth}`. Drop `mcpServerId` (legacy). |
| 2 | `mcpServers.composio` (extend) | `{sessionId, connectedAccountId, status, attemptId, lastCheckedAt}`. Store no key. |
| 3 | `composio.syncCatalog` (cron internalAction) | v3.1 `/toolkits` + `/toolkits/categories` into a cached catalog for the admin picker and Settings. |
| 4 | `integrationStore.startComposioConnect` (update) | Create or reuse a direct-tools session `{toolkits:[slug], authConfigs, tools.enable: allowedTools, mcp:true}`, then `session/{id}/link` with `callback_url` carrying `attemptId`. Save `session.mcp.url` as the row URL. |
| 5 | `composioOAuthCallback` (update) + verifier route | Match `attemptId` + `connected_account_id` + signed-in user, then `complete_auth`, confirm `ACTIVE` and flip the row on. |
| 6 | `composio.disconnect` | `DELETE` (or `revoke`) the connected account and delete the row. |
| 7 | `/composio/webhook` httpAction | Verify the signature. On `expired`, set `credentialRejectedAt` so the UI shows "Reconnect." |
| 8 | `mcpResolve` tweak | Add `x-api-key` from `process.env.COMPOSIO_API_KEY` at call time for Composio rows. |

Alternative: `@composio/convex` offers connect, sync, list, disconnect, webhook storage and AI SDK `getTools`, but its tools skip Whirl's MCP gateway and the package is 3 weeks old **[docs][inferred]**. Borrow its patterns; don't adopt it yet.

## Open questions for David

1. Create a Composio org and project and set `COMPOSIO_API_KEY` in Convex env. Hobby is enough to start. Which org owns it: Roopairs or a new FES one? Apply to the startup program?
2. Should Settings show a curated list, as Whirl does now (admin picks), or the full 1,000+ catalog?
3. Start on managed OAuth (Composio's name on Google and Microsoft consent screens), or register our own apps now? Gmail and Drive scopes need Google verification. Moving later forces everyone to reconnect.
4. Self-hosters bring their own Composio key, as Whirl does today. OK?
5. Confirm FES connectors stay our own MCP servers, not Composio custom toolkits.
6. Pricing changes on 1 Feb 2027. Any budget ceiling for Pro overage?

Prior notes in `~/Projects/composio-setup/` (May-June 2026) assumed single-toolkit MCP plus `mcp.generate`. That approach is now legacy. Their OAuth callback URL and Tool Router GA date (15 Dec 2025) still match.
