# Ecotrak connector plan (partial)

> **PARTIAL. Not finished.** A run-wide stop order on 2026-12-26 ended this
> research early. This file holds only what was read and checked before the
> stop. It has no final pick yet. The section "Not done" lists what is missing.
> Nothing here was built. No Ecotrak account, API key or sign-in was used, and
> nobody contacted Ecotrak.

Written 2026-12-26 (Pacific). Every external page below was read on that date.

Evidence labels:

- **Seen**: I read it at the URL.
- **Snippet**: I saw it only in a search result excerpt and did not load the full page. Re-read the page before relying on it.
- **Repo**: it comes from this repository, with the path.
- **Assumption**: my reasoning, not checked.

## What this repo already has

- Repo. The Ecotrak preset exists and is off. `apps/v2/lib/facility-software.ts` lists it with `kind: "soon"` and the reason "Waiting on Ecotrak to approve FES AI's sign-in address."
- Repo. `docs/fes/facility-software-mcp.md` (checked 23 Dec 2026) records a live probe. MCP URL `https://api.ecotrak.com/mcp`. OAuth with PKCE. Authorization server `https://api.ecotrak.com/oauth`. Scopes `openid email profile offline_access`. Client ID metadata documents supported. Dynamic client registration open. Registration with our callback `https://<deployment>.convex.site/mcp/oauth/callback` failed with `invalid_redirect_uri`, "Redirect URI is not allowed". I did not repeat the registration test.
- Repo. The gateway reads at most 40 tools per server (`MAX_MCP_TOOLS` in `packages/backend/convex/inference/mcp.ts`). Custom MCP servers, and so the presets, are a paid feature and need `MCP_ENCRYPTION_KEY` (`docs/fes/connectors-config.md`, sections 5 and 6).
- Repo. `docs/fes/servicechannel-connector.md` describes the other pattern: a FES-hosted MCP endpoint that calls a vendor REST API with the user's own token.
- Repo. `ops/BACKLOG.md` item 68 asks for one common work-order shape across ServiceChannel, Corrigo, Ecotrak and Fexa. It says a private Field Service MCP with 19 connectors exists outside this repo: "design to plug into it, do not rebuild it".

## Ecotrak MCP server

Source: https://www.ecotrak.com/legal/mcp ("Ecotrak MCP Technical Overview"), Seen 2026-12-26. My fetch cut off inside the last section ("Required Tool List"), so anything after that list is unread.

Ecotrak describes the server as "structured access to Ecotrak facility, asset, troubleshooting, service provider, and work order workflows". The Tool Reference section lists 14 tools:

| Tool | What the page says it does | Reads or writes |
|---|---|---|
| `get_user_info` | User profile, including branch and location access | reads |
| `search_locations` | Finds locations or branches by name, store number or ID. "Returns only locations the user has access to." | reads |
| `search_assets` | Finds assets by name, type or location, inside the user's access | reads |
| `get_asset_info` | Detail for one asset by ID | reads |
| `troubleshooting` | Asset types that have troubleshooting problems | reads |
| `get_problems_for_asset` | Valid problems for one asset | reads |
| `get_problems_for_asset_type` | Valid problems for an asset group or asset type | reads |
| `get_troubleshooting_steps` | Steps for an asset type and problem. The page says to call it before creating a work order | reads |
| `get_priorities` | Priority levels. "Priorities are ordered by ETA in hours, where a lower ETA indicates higher urgency." | reads |
| `get_service_providers` | Providers for an asset and problem. "Providers are returned based on trade assignment. For managed assets, provide assetId. For general assets, provide generalAssetId and branchId." | reads |
| `get_request_categories` | Request categories for work orders | reads |
| `create_work_order` | Creates a work order or service request for an asset. Required: location, asset, problem, priority. Optional: service provider, request category, extra issue description, notes | **writes** |
| `search_work_orders` | Finds work orders by name, type or location, inside the user's access | reads |
| `get_work_order_info` | Detail for one work order by ID | reads |

- Seen. The public OAuth metadata still matches the 23 Dec record: the same authorization server and scopes, PKCE with `S256`, `client_id_metadata_document_supported: true`, and a registration endpoint. An `initialize` call without a token returned 401.
- Seen. `create_work_order` is the only write tool in the Tool Reference. The list has no tool to update, cancel, add a note to or invoice a work order.
- Seen. Ecotrak's own flow is: user, location, asset, problem, troubleshooting steps, priority, provider if needed, category if needed, then create. The page says agents "should not create a work order immediately from incomplete information".
- Snippet. Ecotrak's blog post of 24 July 2026 (https://www.ecotrak.com/resources/blog/ai-in-facilities-workshop-connecting-claude-and-chatgpt-to-ecotrak) says "The access follows your Ecotrak role" and tells customers to "reach out to your Ecotrak CSM" for setup help.
- Snippet. https://www.ecotrak.com/feature/ai says "Compatible with Claude, ChatGPT, Abacus AI, and any LLM. Try 90 days FREE for Ecotrak customers." It lists "LLM Connector" under "Included in every subscription".
- Not known: what happens after the 90 days, and whether a third-party client such as FES AI counts as "any LLM".

## Ecotrak External API

- Snippet. https://api-docs.ecotrak.com/ ("Ecotrak External API") is a Postman documentation site. Auth is OAuth 2.0 client credentials. The client sends `POST https://auth.ecotrak.com/oauth2/token` with `grant_type=client_credentials`, `client_id` and `client_secret`, then sends `Authorization: Bearer <token>` on each call. The docs say: "Contact Ecotrak's customer support to retrieve your client ID and secret."
- Snippet. Ecotrak's public Postman workspace (https://www.postman.com/ecotrakapi/ecotrak-public-apis/overview) has an update note dated 15 July 2026 about "Asset Survey Import". It says: "You will need to contact Ecotrak before using the endpoints so your company can be linked to a customer."
- Assumption. Ecotrak issues client credentials per customer company. Each customer would then ask Ecotrak for a client ID and secret and paste them into FES AI once.
- Not in this file: the endpoint list, object fields, pagination, webhooks and rate limits. The Postman collection was being read when the stop order came.

Third-party routes (Snippet, third party, not checked). Zapier lists an Ecotrak app (https://zapier.com/apps/ecotrak/integrations). MindCloud lists a "Universal API" for Ecotrak that covers "assets, work orders, invoices, and locations" (https://mindcloud.co/docs/universal/rest/ecotrak/latest). Both put a paid middleman between FES AI and Ecotrak. Makini (sibling file `makini.md`) was not checked for Ecotrak.

## Auth model, as far as known

| Route | How the user connects | Where credentials live | Blocker |
|---|---|---|---|
| MCP server | The user clicks Connect, signs in at Ecotrak (OAuth with PKCE) and returns to `/mcp/oauth/callback` | The existing `mcpServers` row. Tokens are encrypted with `MCP_ENCRYPTION_KEY` | Ecotrak rejected our redirect URI on 23 Dec 2026 (Repo) |
| External API | The customer gets a client ID and secret from Ecotrak support and pastes them once | Needs a new FES-hosted endpoint in the ServiceChannel pattern. No code exists | Credentials come from Ecotrak support. Per-customer scope is an Assumption |

## Data mapping (draft)

Our shape is the `serviceRequests` table (Repo: `packages/backend/convex/serviceRequests/tables.ts` and `validators.ts`). There is no equipment table. Equipment is free text on the request: `equipment`, `brand` and `model`. My search of `packages/backend/convex` found no equipment or asset table. A fuller check of the app and other branches was not finished.

| Ours | Ecotrak, from the MCP tool list | Gap |
|---|---|---|
| `siteName`, `zip` | A location or branch, found with `search_locations` | We store no location id |
| `equipment`, `brand`, `model` (free text) | An asset, found with `search_assets`, detail from `get_asset_info` | We store no asset id. Ecotrak's asset fields are not read yet |
| `problem` (5 to 2000 characters) | A problem id from `get_problems_for_asset`, plus the optional issue description | The model must match free text to Ecotrak's problem list, as Ecotrak's page instructs |
| `urgency` (`emergency`, `today`, `this_week`, `flexible`) | A priority id from `get_priorities`, ordered by ETA in hours | Map by ETA. The priority list may differ per customer (Assumption) |
| `company` (`name`, `phone`, `source` of `fes` or `locator`) | An optional service provider from `get_service_providers` | `source` has no value for Ecotrak. The provider's fields are not read yet |
| `status` (`draft`, `submitted`, `contacted`, `scheduled`, `completed`, `cancelled`) | The work order status from `get_work_order_info` | Ecotrak's status list is not read yet |
| `requestKey` (one per opened form, makes a retried submit safe) | None seen | Whether `create_work_order` is safe to retry is unknown |
| `contactName`, `contactPhone` | None seen in the tool list | Unknown |

A new field on `serviceRequests`, such as an Ecotrak work order id, is a schema change. In this run `schema.ts` belongs to the workspace-shapes owner.

## Not done

- External API: endpoint list, object fields, pagination, webhooks, sandbox and rate limits.
- Terms: Ecotrak's terms of service, any API or AI terms, robots.txt, rate limits and fees. There is no terms verdict yet. Unclear is not permission.
- MCP: registration with our callback was not tried again, so the 23 Dec rejection is the latest evidence. Setup steps for Claude and ChatGPT, the plan and price after the 90 day offer, and which clients Ecotrak allows are not confirmed.
- Users: whether the first user is an operator (an Ecotrak customer) or a Service Company (an Ecotrak service provider), and whether providers get any API.
- Third-party routes: Makini, Zapier and MindCloud are not compared.
- What can be built and tested with fixtures only, the phased build and the effort.
- The final pick, and a review by a second model.

## Provisional lean (not the pick)

Assumption, to be tested by the unfinished work. Lead with the MCP server through the existing preset. The reasons known so far:

1. The gateway already speaks OAuth MCP.
2. The 14 tools fit under the 40 tool cap.
3. The tools cover the intake flow that our service request models: find the site, find the asset, pick the problem, try troubleshooting, set the priority, create the work order.
4. The one known blocker is a redirect allowlist entry on Ecotrak's side.

The External API needs credentials that Ecotrak support issues, so it looks like a second step for what the MCP server does not do. This lean can change once the terms and the External API inventory are read.

## Sources

| What | URL or path | Read |
|---|---|---|
| Ecotrak MCP Technical Overview | https://www.ecotrak.com/legal/mcp | 2026-12-26, Seen (tail cut off) |
| Ecotrak protected resource metadata | https://api.ecotrak.com/.well-known/oauth-protected-resource | 2026-12-26, Seen |
| Ecotrak authorization server metadata | https://api.ecotrak.com/oauth/.well-known/oauth-authorization-server | 2026-12-26, Seen |
| Ecotrak blog, connecting Claude and ChatGPT (24 July 2026) | https://www.ecotrak.com/resources/blog/ai-in-facilities-workshop-connecting-claude-and-chatgpt-to-ecotrak | 2026-12-26, Snippet |
| Ecotrak AI feature page | https://www.ecotrak.com/feature/ai | 2026-12-26, Snippet |
| Ecotrak External API docs | https://api-docs.ecotrak.com/ | 2026-12-26, Snippet |
| Ecotrak Public APIs workspace on Postman | https://www.postman.com/ecotrakapi/ecotrak-public-apis/overview | 2026-12-26, Snippet |
| Zapier Ecotrak app (third party) | https://zapier.com/apps/ecotrak/integrations | 2026-12-26, Snippet |
| MindCloud Universal API for Ecotrak (third party) | https://mindcloud.co/docs/universal/rest/ecotrak/latest | 2026-12-26, Snippet |
| Facility software MCP probe | `docs/fes/facility-software-mcp.md` | Repo, dated 23 Dec 2026 |
| Preset list | `apps/v2/lib/facility-software.ts` | Repo |
| Connector configuration | `docs/fes/connectors-config.md` | Repo |
| Service request shape | `packages/backend/convex/serviceRequests/tables.ts`, `validators.ts` | Repo |
| Backlog item 68 | `ops/BACKLOG.md` | Repo |
