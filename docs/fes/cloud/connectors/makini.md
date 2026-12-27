# Makini: integration notes (partial)

> **Partial. The run was stopped on 27 Dec 2026 before this was finished.** This file holds only what was read before the stop.
>
> - **Done:** read the repo's connector docs. Saved 201 pages of Makini's public docs and 32 pages of its site. Read the auth, credits, MCP, provider mode, sync, read, write and ServiceChannel pages.
> - **Not done:** Makini's terms and privacy pages, rate limits, webhooks, the Makini Link details, a check of its MCP sign-in against our OAuth flow, a field-by-field mapping, the phased build with effort, and the final pick.
> - **Next step:** read the saved pages for those gaps, then write the phases and the pick.

Makini (makini.io) sells one API and one MCP server that sit in front of many maintenance, ERP and warehouse systems. **It is a paid vendor. Nothing here commits us to it.** No account was made, no key was used and nobody at Makini was contacted.

Every Makini page cited here was read on 2026-12-27 (UTC). **Inferred** marks our own reading. Everything else is what the linked page says. Nothing was tested against a live connection.

## What it covers for us

The site claims "2,000+ industrial products" (https://www.makini.io/). The docs index has connection guides for 33 systems (https://docs.makini.io/llms.txt). The site map lists 1,189 integration pages and 641 MCP pages (https://www.makini.io/sitemap.xml).

| System | Connection guide in the docs | Integration page on the site | MCP page on the site |
|---|---|---|---|
| ServiceChannel | Yes | Yes | Yes |
| Corrigo | CorrigoPro only | Yes, Corrigo and CorrigoPro | Corrigo only |
| MaintainX | Yes | Yes | Yes |
| UpKeep | Yes | Yes | Yes |
| Limble | No | Yes | Yes |
| FMX | No | Yes | Yes |
| Ecotrak | **No** | Yes | **No** |
| Fexa | No | Yes | No |

**Inferred:** a page on the site is not proof of a working connector. For Ecotrak we found a generic marketing page (https://www.makini.io/integrations/ecotrak) and nothing in the docs.

## Replace or complement the direct connectors

**Ecotrak.** Nothing we read shows a working Makini connector, so it cannot be counted on to replace the direct Ecotrak MCP route in `docs/fes/facility-software-mcp.md`.

**ServiceChannel.** Makini documents a real connector, but it does not remove the hard step. From https://docs.makini.io/connecting-servicechannel.md:

- The customer's admin still registers an app in ServiceChannel (Super Admin on a subscriber account, or admin rights on a provider account). That is the same step as model B in `docs/fes/servicechannel-connector.md`.
- The user then gives Makini four things: client ID, client secret, ServiceChannel username and password.
- "a login that only works through your company's single sign-on can't be used here."
- The connection breaks when that account's password changes.
- Production and Sandbox2 are both supported.

Our own plan uses the authorization code flow only, so the user types a password at ServiceChannel and nowhere else. **Inferred:** on sign-in, the direct connector is the better one for the customer.

What Makini lists for ServiceChannel (https://docs.makini.io/supported-data-2575654m0.md): 21 data models and 23 write operations across 8 of them. Work orders can be created, updated, accepted, rejected, started, held, resumed, completed, cancelled and set to a status. Comments, attachments and quotes can be created. Invoices can be created, approved and set to a status.

Gap: its work order field list has no field named trade or NTE, and our planned `create_work_order` sends both. Makini lets a write carry the source system's own fields in `__passthrough` (https://docs.makini.io/writing-data-2485478m0.md). Whether that covers these two is untested.

## Auth

From https://docs.makini.io/authentication-1962577m0.md unless noted:

| Token | Reaches | How we get it |
|---|---|---|
| Connection token | One customer's connection, on `https://api.makini.io/v4` | Makini Link, an OAuth authorization code flow with a refresh token |
| Management token | Our Makini account, on `https://api.makini.io/mgmt`. It never reads connection data | Client credentials grant |

- Access tokens last 1 hour. The Makini Link refresh token rotates on every use, so the newest one must be stored each time.
- Reads need the scope `connection:data:read` (https://docs.makini.io/reading-data-2485476m0.md). Writes need `connection:data:write` (https://docs.makini.io/writing-data-2485478m0.md).
- If our Makini subscription lapses, the API and MCP answer `402 MAKINI_SUBSCRIPTION_INACTIVE` for every customer (https://docs.makini.io/connection-credits-1962580m0.md).

## Endpoints

The left column is the tool list already planned in `docs/fes/servicechannel-connector.md`. The pairing is **inferred** from Makini's docs index.

| Planned tool | Makini v4 call |
|---|---|
| `find_locations` | `GET /v4/locations` |
| `list_work_orders` | `GET /v4/work-orders` |
| `get_work_order` | `GET /v4/work-orders/{id}` |
| `get_work_order_options` | `GET /v4/taxonomies` (statuses, priorities, categories) |
| `create_work_order` | `POST /v4/work-orders` |
| `list_notes`, `add_note` | `GET` and `POST /v4/comments` |
| `update_status` | `POST /v4/work-orders/{id}/actions/set-status` |

Two behaviours shape any build:

- **Reads are a synced copy, not live.** Lists return "the data Makini has synced" (https://docs.makini.io/reading-data-2485476m0.md). Sync runs every 15 minutes at best, every 6 hours is "recommended for most platforms", and the plan decides which frequencies are available (https://docs.makini.io/sync-schedules-2485460m0.md).
- **Writes are queued.** A write answers `202` with a `writeId`. The result comes from polling `GET /v4/writes/{writeId}`, which ends as `succeeded`, `partial` or `failed`. An `Idempotency-Key` makes a retry safe for 24 hours (https://docs.makini.io/writing-data-2485478m0.md).

## The MCP route

From https://docs.makini.io/mcp-quickstart-2485394m0.md:

- One URL, `https://mcp.makini.io`, or `https://mcp.makini.io/<clientId>` for one application. Streamable HTTP with OAuth sign-in.
- Six tools: `list_platforms`, `verify_platform_authentication`, `search_platform_tools`, `execute_read_tool`, `execute_write_tool`, `request_tool_access`. That fits our 40-tool cap per server.
- Reads and writes are separate tools, and answers come "straight from the connected system", unlike the v4 API.
- People sign in with a code sent to a work email. Personal addresses such as Gmail cannot sign up.

For a product with its own customers there is provider mode (https://docs.makini.io/provider-mode-2485395m0.md). Our backend would create each customer and user, and store one long-lived token per user. Makini shows that token once. It stops working after 90 days unused.

**Not checked:** whether Makini's sign-in accepts our dynamic client registration and callback address. That decides whether a one-click preset in `apps/v2/lib/facility-software.ts` would work.

## Price, as publicly stated

- Makini charges per connected system, not per API call. A connection costs 1, 2 or 4 credits depending on the platform's tier (https://docs.makini.io/connection-credits-1962580m0.md).
- The trial is 30 days with 1 credit, enough for one connection in the lowest tier (same page).
- **No dollar price was found on Makini's own pages.** The pricing page text we read has no plan names, prices or tiers (https://www.makini.io/pricing). A search result shows its calculator asking for an email first (https://pricing.makini.io/). We did not open it or enter one.
- One third-party listing says "from $ 500.0/month" (https://crozdesk.com/software/makini). Seen only in a search result, so it is unconfirmed.
- The tier for ServiceChannel, Corrigo or Ecotrak was not found.

## Pick

**Not made yet.** The terms, the MCP sign-in check and the effort are still open.

Early lean, **inferred** from the pages above: build Ecotrak and ServiceChannel directly, and treat Makini as a possible later add-on for systems we will not build ourselves, starting with its MCP URL.
