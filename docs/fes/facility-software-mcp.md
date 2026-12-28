# Facility software: official MCP endpoints and auth

Checked 23 Dec 2026. Backs the facility software entries in the integration
registry, `packages/backend/convex/integrationRegistry/entries.ts`, which the
Integrations page shows. Which way an app connects is decided by
[the rule in connectors-config.md](connectors-config.md#how-any-app-connects):
Composio first, then the vendor's own MCP server, then our own plugin.

**How each row was checked.** An unauthenticated MCP `initialize` POST to the
URL, then the discovery documents the server pointed at
(`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`).
Dynamic client registration (DCR) was tested twice: once with an invalid body
(shows whether registration is open, creates nothing) and once with our
production redirect URI `https://aromatic-swordfish-453.convex.site/mcp/oauth/callback`,
exactly what a user's Connect click sends. For the two vendors that accepted
it, the vendor sign-in page was loaded with the new client. No vendor account
was created and no sign-in was completed, so no token exchange or tool call
was tested. Our own discovery code (`discoverAuthServer` in
`packages/backend/convex/inference/mcpOAuth.ts`) was run against each URL and
resolved every OAuth server correctly.

## Results

| Vendor | Official MCP URL | Auth | DCR | Our redirect accepted | Preset |
|---|---|---|---|---|---|
| MaintainX | `https://mcp.maintainx.com/mcp` | OAuth 2.1 + PKCE. AS issuer `https://mcp.maintainx.com/mcp`, authorize at `app.getmaintainx.com/api/mcp/oauth/authorize`. Scopes `mcp:read offline_access` | Open | **Yes** (201, then sign-in page loads) | **Connect** (one click) |
| FMX | `https://mcp.iris.gofmx.com/mcp/tools/mcp` | OAuth + PKCE, public client (`token_endpoint_auth_methods: none`). Scopes `openid email api_read_all api_write_all offline_access` | Open | **Yes** (201, then sign-in page loads) | **Connect** (one click) |
| Limble | `https://mcp.limblecmms.com/mcp` | No OAuth. Headers `Limble-Client-ID` and `Limble-Client-Secret` (a Limble API key pair a Super User creates) | n/a | n/a | **Add API keys** (prefilled form; values go through the encrypted header path) |
| Ecotrak | `https://api.ecotrak.com/mcp` | OAuth + PKCE. PRM at `api.ecotrak.com/.well-known/oauth-protected-resource`, AS `https://api.ecotrak.com/oauth`, scopes `openid email profile offline_access`. Also supports client ID metadata documents | Open, but redirect allowlist | **No**: `invalid_redirect_uri`, "Redirect URI is not allowed" | Coming soon |
| Square | `https://mcp.squareup.com/mcp` | OAuth + PKCE. AS `https://mcp.squareup.com` | Open, but redirect allowlist | **No**: "domain not in allowlist". Square's docs point to an allowlist request form | Coming soon |
| ServiceChannel | none found | Official REST API with OAuth (see `servicechannel-connector.md`) | n/a | n/a | Coming soon (our own connector, plan only) |
| UpKeep | none found | REST API, Enterprise plan | n/a | n/a | Coming soon |
| Toast | none found (registry entries are third party) | Standard API, read only, restaurant-created credentials | n/a | n/a | Coming soon |

FMX's protected-resource document lives at a non-standard path
(`/mcp/tools/.well-known/oauth-protected-resource`, named in its
`WWW-Authenticate` header). Our discovery misses it, falls back to the origin
as the authorization server, and still lands on the right metadata with the
same `resource` value, so no code change was needed.

## Who needs what from the vendor

- **One click today:** MaintainX, FMX. Each user still needs the vendor plan
  that includes MCP (MaintainX Assist; FMX early access).
- **Needs a vendor allowlist entry for our callback host
  (`aromatic-swordfish-453.convex.site`), not a client ID, to use the vendor's
  own server:** Ecotrak, Square.
  Ask Ecotrak through its customer success team; Square has a request form
  (we did not submit it). When Ecotrak approves, add its URL above as a custom
  server and sign in once. If that works, make its registry entry
  `status: "live"` with `connect: { kind: "oauth", url }`. Square is in
  Composio, so [the rule](connectors-config.md#how-any-app-connects) sends it
  there (not tested yet). If the Convex site host ever changes (custom domain),
  the allowlist entries must change too.
- **Needs keys from the customer, no vendor step:** Limble.
- **No official MCP:** ServiceChannel, Corrigo, UpKeep, Toast. Composio's
  catalog doesn't have them either (checked December 27, 2026).

## Limits worth knowing

- MaintainX's MCP is read only (`mcp:read`). Creating work orders needs its
  REST API (Premium and Enterprise) or the Composio MaintainX toolkit.
- Chat shows the model up to 40 of a server's tools with their inputs
  (`MAX_MCP_TOOLS`), or fewer if they don't fit in 16,000 characters. It names
  the rest, and the model asks for their inputs when it needs one. Past about
  300 tools, some names don't fit either, and the model searches for those by
  what they do. FMX says its MCP mirrors its whole API, so expect this there.
- Custom MCP servers, and so these presets, are a paid feature
  (`startOAuth` and `testConnection` check the plan).

## Sources

- MaintainX: https://help.getmaintainx.com/build/mcp/connect , https://help.getmaintainx.com/build/mcp/about-mcp
- FMX: https://help.gofmx.com/hc/en-us/articles/49613077608717
- Limble: https://help.limblecmms.com/en/articles/12902567-limble-mcp-user-setup-guide
- Ecotrak: https://www.ecotrak.com/legal/mcp (tool list; URL not printed there, found by probing `api.ecotrak.com/mcp`)
- Square: https://developer.squareup.com/docs/mcp (allowlist note under Windsurf)
- Toast, UpKeep: official MCP Registry search (`registry.modelcontextprotocol.io/v0/servers?search=`), https://cotlet.dev/api-mcp-status/toast , https://supergood.ai/api-report-card/upkeep
- Research catalog: `fm-connector-catalog.md` (Aside session artifact, 22 Dec 2026)
