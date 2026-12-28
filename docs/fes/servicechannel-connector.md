# ServiceChannel connector for FES AI

> **PLAN ONLY.** Nothing here is built, registered or approved. No
> ServiceChannel app, account or sandbox write was made for this document.
> Wider ServiceChannel work (provider integration, terms and pricing review,
> the local research MCP) is owned by a separate Aside chat, "Service Channel
> AI". This doc covers only the shape of a FES AI connector and defers to
> that chat on commercial and terms questions.

> **Model A is out** (David, 27 Dec 2026): FES AI doesn't register with app
> makers or contact them (level 3 in `connectors-config.md`).

Written 23 Dec 2026. Evidence: ServiceChannel developer docs (links at the
end), plus earlier read-only sandbox and production checks recorded by the
owning chat (summarized, not repeated, here).

## Why our own connector

ServiceChannel is the biggest restaurant and retail FM network, and it has no
official MCP server (checked 23 Dec 2026; see `facility-software-mcp.md`).
It does have a full REST API (v3 plus OData) with OAuth 2.0 and a public
sandbox. Until a connector exists, the Integrations page lists
ServiceChannel as "Not available yet".
It isn't in Composio either, which makes it level 4 of
[the rule for how apps connect](connectors-config.md#how-any-app-connects): we
build nothing until a real customer asks for it, and starting then is David's
decision.

## Who uses it

Two kinds of ServiceChannel account can connect:

- **Subscriber** (the restaurant brand or operator). Creates and tracks work
  orders at its own locations.
- **Provider** (a Service Company the subscriber dispatches). Reads assigned
  work orders, adds notes, updates status. Provider calls usually need a
  `SubscriberId` on each request.

FES AI's users are mostly Service Companies, so provider mode is the first
target; subscriber mode uses the same tools with fewer required fields.

## Auth shape

ServiceChannel OAuth facts from its docs:

| Item | Production | Sandbox2 (SB2) |
|---|---|---|
| Authorize | `https://login.servicechannel.com/oauth/authorize` | `https://sb2login.servicechannel.com/oauth/authorize` |
| Token | `https://login.servicechannel.com/oauth/token` | `https://sb2login.servicechannel.com/oauth/token` |
| API base | `https://api.servicechannel.com/v3` | `https://sb2api.servicechannel.com/v3` |

- Grants: authorization code, and resource owner password. **We use
  authorization code only**; FES AI never sees a ServiceChannel password.
- Token requests use HTTP Basic with `client_id:client_secret`.
- Access token lives 600 seconds; refresh token 30 days.
- No OAuth scopes are documented. Access follows the signed-in user's
  ServiceChannel role and location permissions.
- No dynamic client registration and no MCP discovery documents. A client ID
  only exists after someone registers an app inside a ServiceChannel account.
- Universal (multi-account) subscriber users pick a child account with a
  second token call carrying `subsidiary_id`.

### App registration: who does it

ServiceChannel requires "a subscriber account with the Super Admin role or a
provider account with admin rights" to register an app (Admin > Permissions >
API Integration, or the app registration page). Registration asks for a
product name and callback URI and returns `client_id` and `client_secret`.

That gives two connection models. We plan for B and test A:

- **A. One FES AI app for everyone.** We register a single app and every user
  signs in through it. Unknown whether a client registered in one account can
  authorize users of other accounts. Test in SB2 with the published sandbox
  users before relying on it.
- **B. Bring your own app (baseline).** The Service Company's provider admin
  (or the restaurant's Super Admin) registers an app in their own account with
  callback `https://<convex-site>/mcp/oauth/callback`, then pastes the client
  ID and secret into FES AI once. Their users then sign in with one click.

### Where credentials live

Reuse the existing `mcpServers` row and its encrypted fields. Nothing new is
stored anywhere else:

- `oauth.clientId`, `oauth.clientSecretCipher` (via `encryptSecret`),
  `oauth.authorizationEndpoint`, `oauth.tokenEndpoint` hold the
  ServiceChannel app and endpoints.
- `oauth.accessTokenCipher`, `oauth.refreshTokenCipher`, `oauth.expiresAt`
  hold the grant. `resolveBearer` already refreshes with Basic client auth
  when a secret is present, which matches ServiceChannel.
- The one new piece is a way to start the flow with a supplied client instead
  of DCR: an action like `startOAuthWithClient({ id, clientId, clientSecret,
  environment })` that writes the fields above and reuses `beginOAuthFlow`,
  `buildAuthorizationUrl` and the existing `/mcp/oauth/callback`.
- Open check: whether ServiceChannel tolerates the extra `code_verifier`,
  `resource` and `state` parameters our flow sends. Test in SB2.

## Server shape

A FES-hosted MCP endpoint (for example `/mcp/servicechannel` on the Convex
site, next to the other HTTP routes) that receives the user's ServiceChannel
bearer from the gateway and calls the v3 API. It holds no state and no
credentials of its own. The preset row points at it with `kind: "oauth"`
once model B ships.

Environment (Production or SB2) is a per-row setting so demos and tests never
touch production.

### Tools (first cut)

| Tool | Calls | Notes |
|---|---|---|
| `find_locations` | `GET /odata/locations` (`$filter=SubscriberId eq …` for providers) | Store number vs `LocationId`: StoreId is not unique across subscribers |
| `list_work_orders` | `GET /odata/workorders` with `$filter` on status, location, trade | OData silently limits to a 90-day CallDate window; always pass a date filter and say so |
| `get_work_order` | `GET /workorders/{workorderId}` | |
| `get_work_order_options` | `GET /workorders/categories`, `GET /odata/trades` or `GET /odata/locations({id})/trades`, `GET /workorders/priorities`, `GET /workorders/statuses` | `subscriberId` query param for providers |
| `create_work_order` | `POST /workorders` (`ContractInfo` with StoreId or LocationId, TradeName, ProviderId; Category, Priority, Nte, CallDate, Description) | Subscriber mode mainly. Ask the user to confirm before sending. CallDate in UTC |
| `list_notes` / `add_note` | `GET` / `POST /workorders/{workorderId}/notes` | |
| `update_status` | `PUT /workorders/{workorderId}/status` (`Status.Primary`, `Status.Extended`, `Note`) | Some provider status changes need subscriber approval |

Writes always ask the user first, keep the request small, and return the
ServiceChannel ID that was created or changed.

### Roll-out order

1. Read-only tools in SB2 with the published sandbox users (model B with a
   sandbox app).
2. Test model A (one app across accounts) in SB2.
3. Notes and status for providers, behind a confirmation step.
4. Create work order for subscribers.
5. Production only with a named pilot customer whose admin registers the app.

## Cost and partner notes

- API use falls under ServiceChannel's Web Services Integration terms, which
  tie access to a customer Product Order Form. ServiceChannel's integration
  page has advertised paid provider API access. Whether a given customer's
  existing contract covers a third-party assistant is not known.
- Earlier checks by the owning chat found a provider admin could register an
  app in production with no payment screen. That shows a technical path, not
  a commercial entitlement.
- Working assumption: FES AI does not depend on a paid ServiceChannel API
  plan. Any pilot needs the customer to confirm, with their own ServiceChannel
  rep, that API access is covered. FES AI does not contact ServiceChannel on a
  customer's behalf.
- No partner program application is planned for this connector.

## Open questions

1. Can one registered app authorize users of other accounts (model A)?
2. Does the authorize endpoint accept PKCE, `state` and `resource`, or must
   the flow drop them for ServiceChannel?
3. Is refresh-token rotation used (new refresh token on each refresh)? The
   refresh path already keeps the old one if none is returned.
4. Which provider write actions need subscriber approval in practice?

## Sources

- Authentication: https://developer.servicechannel.com/basics/general/authentication
- App registration: https://developer.servicechannel.com/basics/general/app-registration/
- Create a work order (classic): https://developer.servicechannel.com/guides/wo/create-wo-classic
- Update status: https://developer.servicechannel.com/guides/wo/update-wo
- Find and filter: https://developer.servicechannel.com/guides/wo/find-and-filter-wo
- Requests and base URL: https://developer.servicechannel.com/basics/general/requests
- Notes endpoints (third-party API catalog, matches swagger operation IDs): https://apis.io/apis/servicechannel/servicechannel-notes-api
- WSI terms: https://servicechannel.com/wsi-terms-of-service
