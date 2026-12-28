# Connectors and integrations: configuration requirements

## How any app connects

David's four levels, decided December 27, 2026. Take the first one that fits.

1. **Every app that is ready in Composio is on the Integrations page.** They sit under Composio's own category names, in Composio's order of use, with nothing customized. Nobody has to sign in to an app first for it to go live. Each app says how people connect it: "OAuth", "API key", "No sign-in", or Composio's own method in plain words. The button is the same everywhere, and Composio's page asks for the key.
2. **A company's own MCP server that anyone can connect to is added.** The company made it itself, the app isn't in Composio, and nobody has to ask the company first. It gets a prefilled entry in the registry, like FMX and MaintainX: one Connect button, and the person signs in on the company's page. An app with no MCP server, with one somebody else built, or with one that needs approval is set aside. The list is below, and the work waits until after launch (ROO-1408).
3. **What we can't do ourselves, we don't do.** Nobody registers FES AI with an app maker, and nobody emails, applies to or fills in a form with Composio or any provider. An app that needs that says "Not available yet" and gets no other work. The one exception is a company's own MCP server that accepts us with no registration by hand and no contact. Those are checked after launch (ROO-1407). Jobber's server has no automatic registration, so it is out for now.
4. **A connector of our own waits for a real customer.** ServiceChannel, Corrigo, UpKeep and Toast aren't in Composio and have no MCP server of their own that we could find. For launch we build nothing for them: no build, no research, no contact. ServiceChannel is first, and only when a real customer asks for it. Starting it, or paying for its API access, goes back to David then. If one of the four publishes its own open MCP server, it moves to level 2.

Whatever the level, people can always add their own MCP server (section 6), and there is no paid middleman in between.

Exception (Aside's suggestion, not David's): MaintainX is in Composio too (API key only), but the live card keeps MaintainX's own server because its one-click sign-in is easier for people.

### Level 2: the 15 to add after launch

Checked on public pages only, December 27, 2026. Each company has its own page about its server, and the server publishes automatic registration with S256. Nobody has signed in to any of them. An app is added once automatic registration accepts our callback and Connect reaches the company's sign-in page. If it refuses our address, the app is set aside like Ecotrak.

| App | Server | Good to know |
|---|---|---|
| ResQ | `https://api.getresq.com/mcp` | |
| Xenia | `https://mcp.xenia.team/mcp` | |
| Visitt | `https://mcp.visitt.io/mcp` | |
| Cryotos | `https://mcp.cryotos.com/mcp` | Check first: it lists only sign-in methods with a client secret, and `mcpOAuth.ts` registers with "none" |
| MarginEdge | `https://mcp.marginedge.com/mcp` | Read only. Needs a MarginEdge Admin or Franchisee Admin |
| Apicbase | `https://mcp.apicbase.com/mcp` | Australia: `https://mcp.au1.apicbase.com/mcp` |
| Deliverect | `https://mcp.deliverect.com/mcp` | Read only |
| Foodics | `https://mcp.foodics.com/mcp` | Read only. Needs the owner account |
| Fiest | `https://mcp.fiest.io/mcp` | |
| Bytes | `https://api.byteseats.com/mcp` | |
| Fergus | `https://mcp.fergus.com/mcp` | Needs a Full User with Master permissions |
| JobTread | `https://api.jobtread.com/mcp` | |
| FieldCamp | `https://mcp.fieldcamp.ai/mcp` | |
| Trak | `https://mcp.trak.co/mcp` | |
| Repair-CRM | `https://repaircrm.app/mcp` | Read only. Needs an AI Seat |

Set aside, with no work: Facilio, Onetrace, Coast, MaintMaster, Infraspeak, Fracttal, Ecotrak, Jobber and Housecall Pro. AccuLynx is in Composio already.

## What each connector needs

What each connector the app offers needs in order to work: the environment variables or vendor settings it depends on, the vendor setup steps, and how to verify it. Verification uses the product itself or aggregate-only checks. Never read raw tables to check a deployment: `npx convex run connectors/migrate:health` returns counts only (no ids, names or account data).

Where variables live: every connector secret is a Convex environment variable on the backend deployment (`npx convex env set NAME value`; list names with `npx convex env list`). The web app needs only its public URLs (`NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL`, `NEXT_PUBLIC_SITE_URL`) plus its auth keys. `CONVEX_SITE_URL` is provided by Convex and builds every OAuth and Composio callback URL; never set it by hand.

## Environment variables

| Variable | Needed by | Required |
|---|---|---|
| `COMPOSIO_API_KEY` | The Composio apps on the Integrations page, admin Extensions | Yes, for any Composio connector |
| `COMPOSIO_CALLBACK_VERIFIER` | Composio sign-ins finish on the app's `/connectors/verify` page | Yes in production, where it is on and has to stay on. Composio's project setting must point at that page (below) |
| `COMPOSIO_WEBHOOK_SECRET` | Composio expiry webhook (`/composio/webhook`) | Recommended, for "Needs reconnect" on expiry |
| `COMPOSIO_DEFAULT_PERMISSIONS` | Takes Gmail, Google Calendar, Google Sheets, Google Drive or Outlook back to Composio's own, wider permissions (section 1) | Leave unset. Only to go back |
| `MCP_ENCRYPTION_KEY` | Custom MCP servers and OAuth presets (encrypted headers and tokens) | Yes, for every app on the Integrations page that isn't a Composio one |
| `FES_DIRECTORY_MCP_URL` | FES Directory tools in chat | Yes, for FES search |
| `FES_DIRECTORY_MCP_TOKEN` | FES Directory, only when the endpoint requires a bearer token | Optional |
| `SITE_URL` | App links in server-built pages | Yes |

## 1. Composio toolkits (the Integrations page)

Each user connects their own SaaS account through Composio's hosted sign-in. Chat then calls that toolkit's tools through a per-user Tool Router session pinned to the connected account (`packages/backend/convex/connectors/*`). The integration registry, `packages/backend/convex/integrationRegistry/entries.ts`, holds the setup, logos and wording of the apps we wrote up ourselves. It doesn't decide which apps are available: every other toolkit in Composio's catalog is too.

**The catalog is our own copy.** `connectors/sync.ts` saves all of it once a day, and when someone opens the page with a copy older than that, in about six requests. Paging, categories and search read the copy (`connectors/browse.ts`), so browsing never asks Composio. While Composio is down the last copy stays.

- **Categories:** Composio's API gives an app tags, not a category. `connectors/categories.ts` turns the tags into the 19 names. An app can be in several. One whose tags say nothing about what it does (only "model-context-protocol") is under "All toolkits" and in search. The log names a tag that has no category yet.
- **Left out** (`connectors/offered.ts`), on the page and in `flow.connect`:
  - Apps that act on Composio's account or ours: Composio itself, its test app, Google Maps and Google Super. Composio [bills Google Maps in credits](https://composio.dev/pricing/platform) from the first call, outside Instant.
  - Apps with no sign-in, unless all their tools do is look up public information. We read the tools of each one on December 27, 2026. A new one stays out until somebody reads its tools.
- **Our plan's limits** are for everyone together: 100,000 tool calls a month, and 20,000 of those through Composio's own OAuth apps. On the free plan calls stop at the limit until the next month. The chat then says so in plain words (`explainPlanLimit` in `inference/mcpDiagnostics.ts`).
- **Approval:** every action in every app waits for the person's approval, whatever the app says about it (`agentKit/policy.ts`, `tests/newAppApproval.test.ts`).

This is level 1 of [the rule above](#how-any-app-connects). Each of these registry entries also has a `source` note on what stands in the way of the vendor's own MCP server. The vendor pages behind those reasons, read on December 27, 2026: [Google's servers](https://developers.google.com/workspace/guides/configure-mcp-servers) and [Google's app review](https://developers.google.com/workspace/gmail/api/auth/scopes), [Microsoft](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/), [Slack](https://docs.slack.dev/ai/slack-mcp-server/), [Intuit](https://developer.intuit.com/app/developer/qbo/docs/get-started/develop-your-mcp-app), [HubSpot](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/create-a-custom-mcp-connector), [Salesforce](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/setup-overview), [Notion](https://developers.notion.com/guides/mcp/build-mcp-client), [Airtable](https://airtable.com/developers/agents/mcp/getting-started) and [Twilio](https://www.twilio.com/docs/ai/mcp).

- **Needs:** `COMPOSIO_API_KEY`, and `COMPOSIO_CALLBACK_VERIFIER` in production. `COMPOSIO_WEBHOOK_SECRET` is optional.
- **Vendor setup (Composio dashboard, the project the API key belongs to):**
  1. Set the project's callback verifier URL to `<app origin>/connectors/verify`, then `COMPOSIO_CALLBACK_VERIFIER=on`. Production has both, read in the Composio and Convex dashboards on December 27, 2026, and has to keep both: with only one of them, no OAuth connection can finish. A deployment without them finishes sign-ins on the callback instead.
  2. Add a webhook to `https://<deployment>.convex.site/composio/webhook` for the `connected_account.expired` event, and put its signing secret in `COMPOSIO_WEBHOOK_SECRET`.
  3. Each curated toolkit needs an auth config Composio can use. Toolkits with Composio-managed auth work as is. One that only takes OAuth and has no managed auth would need an app of ours registered with that provider, which we don't do (level 3). It says "Not available yet" in place of its button, and `flow.connect` refuses it.
  4. Check the Composio plan's two limits (above) against expected use.
  5. Instant: every session the app creates from now on sets `instant: false`, so it never spends from the org's Composio balance through Composio-owned accounts, whatever the project's "Instant Toolkits" setting (https://docs.composio.dev/docs/instant-tools). Sessions stored before that keep Composio's default (Instant permitted) until they are recreated: a pinned session on its next re-pin, a link session when Composio drops it, and a stored no-auth session only when the row is removed and added again. Keep the project's "Instant Toolkits" setting off (its default) to cover them.
- **What Google and Microsoft are asked for:** `packages/backend/convex/connectors/appAccess.ts` has the permissions and the tools for Gmail, Google Calendar, Google Sheets, Google Drive and Outlook. The first time someone connects one of them, the app makes its own auth config at Composio ("FES AI gmail" and so on) that asks for only those, and uses it for everybody after that. The key needs read and write access to auth configs.
  - Every permission on the list is one Composio's managed app asks for by default. Composio passes other ones on, but Google can then show "This app is blocked" (https://docs.composio.dev/docs/authentication/controlling-scopes#google-scope-approvals, https://github.com/ComposioHQ/composio/issues/3281). Asking Gmail for less than full mail access would need a Google app of our own, which we don't register (level 3).
  - Nobody is stopped by a refused one (`connectors/authConfigs.ts`). When Composio refuses it, or doesn't answer when the auth config is made, the same click signs in the old way, and the log says `Composio didn't take the smaller permissions`. When Google's or Microsoft's page refuses it, or Composio refuses the finished connection its session, connecting again goes the old way, until the small one has worked for one person.
  - Older auth configs and the people connected with them stay as they are. Somebody connected before gets the small set when they sign in again, and the shorter tool list then or when their session is made again.
  - **To go back:** `npx convex env set --prod COMPOSIO_DEFAULT_PERMISSIONS all`, or app names, as in `gmail,outlook` (the others are `googlecalendar`, `googlesheets` and `googledrive`). It works on the next click, with no release, and gives the app all of Composio's tools again. The card then says that the sign-in asks for more. `npx convex env remove --prod COMPOSIO_DEFAULT_PERMISSIONS` undoes it.
- **After deploying session pinning:** run `npx convex run connectors/migrate:pinSessions` once. The Integrations page also re-pins a user's rows when they open it.
- **Verify:**
  1. As a seated member, open Integrations and connect one of the Composio apps. You go to Composio's sign-in, then back to the app.
  2. The card reads "Finishing setup…" briefly, then "Connected". In a new chat, ask for something only that toolkit can answer and check its tools are offered.
  3. Run `npx convex run connectors/migrate:health`: `unpinned` should be 0 a minute after connecting.
  4. Choose "Disconnect and revoke access" from the card's menu. The card says it is still removing access, then "Access removed" once Composio confirms a full revoke, asks you to check the app when Composio reports only part of the grant revoked, or says it couldn't confirm (some providers can't be revoked programmatically). `health` then shows `cleanup.pending` back at 0.
- **Watch:** `health.cleanup.failed` counts provider deletes that outlasted their retries and revokes Composio didn't confirm; check it after a Composio outage.

## 2. Admin Extensions (Composio store listings)

A platform admin picks a Composio toolkit on the console's Extensions page (`convex/composio.ts`). That creates a Composio-managed auth config and a v3 MCP server, and adds a pre-approved listing to the integrations store. Users install it and connect through the same per-user session flow as the other Composio apps.

- **Needs:** `COMPOSIO_API_KEY`, plus the verifier and webhook setup above.
- **Vendor setup:** none beyond section 1. Adding a toolkit creates an auth config and MCP server in the Composio project. Toolkits without managed auth fail at add time with Composio's error, by design.
- **Verify:** as a platform admin, add a toolkit with managed auth, install it as a member, connect it, then remove it from Extensions.
- **Tool Router flag:** Composio's docs say an auth config created outside a session needs `is_enabled_for_tool_router: true` before sessions can match its accounts by user (https://docs.composio.dev/docs/authentication/session-cant-find-account). New listings get it (`POST /api/v3.1/auth_configs`). `npx convex run connectors/migrate:listingAuthConfigHealth` counts older listings whose config may lack it (`mayLackFlag`); turning it on for those is `PATCH /api/v3.1/auth_configs/{id}` with `{"type": "default", "is_enabled_for_tool_router": true}` (`type` is the required discriminator; "default" is the variant for Composio-managed configs) (https://docs.composio.dev/reference/api-reference/auth-configs/patchAuthConfigsByNanoid), an operator step.
- **Known gap:** Extensions' MCP servers use Composio's `/api/v3/mcp/servers`, which Composio's current spec marks deprecated in favor of session MCP (https://docs.composio.dev/docs/sessions-via-mcp).

## 3. FES Directory (native chat tools, and the public MCP endpoint)

Chat's FES Directory tools (find Service Companies near a place, brand coverage, listings) call the read-only FES Directory MCP endpoint (`convex/fes/client.ts`). The same public endpoint is what `/connect` tells users to add to Claude or ChatGPT (`apps/v2/lib/connect.ts`).

- **Needs:** `FES_DIRECTORY_MCP_URL`. `FES_DIRECTORY_MCP_TOKEN` only if the endpoint requires a bearer token.
- **Vendor setup:** none.
- **Verify:** in chat, ask who repairs a common brand near a ZIP and expect FES Directory listings. If the URL is wrong, the tool says an admin needs to check `FES_DIRECTORY_MCP_URL`.

## 4. Manufacturer locator (`manufacturer_locator`, `packages/connectors`)

A native chat tool that asks public manufacturer service locators when FES Directory has nothing for a brand and place. Only sources whose terms allow it are on (`packages/backend/convex/fes/locatorConfig.ts`; terms in `packages/connectors/README.md`).

- **Needs:** nothing. ZIP lookups use a keyless public service; results are cached in Convex tables.
- **Verify:** ask chat for a service agent for an enabled brand near a ZIP that FES Directory doesn't cover. Answers carry "Listed by <manufacturer>".
- **When a maker's site turns the app away:** the other sources still answer, and the card says that maker's own locator could not be reached and what to do instead. The app asks that host again after an hour, or after a minute if it only said to slow down. Bullseye, which serves Pitco and Southbend, did this to a cloud machine on 2026-12-27.
- **When a lookup takes too long:** it ends by itself after 40 seconds and shows the companies it has. A source that hadn't answered by then counts as not reached.
- **What a maker's robots.txt allows** is read once and kept for 24 hours, so a change on their side reaches the app within a day. To stop asking a maker sooner, switch its source off in `locatorConfig.ts`.
- **By design:** sources with unclear terms stay off until their terms are re-checked.

## 5. Facility software (the Integrations page)

Prefilled custom MCP servers for maintenance and work-order systems (the registry's entries that don't use Composio, plus Square, evidence in `docs/fes/facility-software-mcp.md`). They are normal `mcpServers` rows. OAuth uses dynamic client registration with the callback `https://<deployment>.convex.site/mcp/oauth/callback`.

| Preset | Kind | Needs |
|---|---|---|
| MaintainX | OAuth, one click | The customer's MaintainX plan includes its MCP assistant |
| FMX | OAuth, one click | FMX MCP access on the customer's account |
| Limble | API key headers | A Limble API key pair from the customer's administrator |
| Ecotrak | Coming soon | Nothing from us. Its server only takes sign-in addresses it has approved, and we don't ask (level 3) |
| Square | Coming soon | Nothing from us. It moves to Composio, which has its own sign-in for it |
| Roopairs | Coming soon | Someone with an account signs in to its own server once and asks a question |
| ServiceChannel, Corrigo, UpKeep, Toast | Coming soon | In neither Composio nor an official MCP server. We build nothing until a real customer asks ([level 4](#how-any-app-connects)) |

- **Needs:** `MCP_ENCRYPTION_KEY`.
- **Vendor setup:** none. A vendor that only takes callbacks it has approved is out (level 3).
- **Verify:** on a plan with custom servers, click Connect on an OAuth preset, sign in at the vendor, return to the app, and check the row is connected. Then ask chat for open work orders.
- **Limits:** chat shows the model up to 40 of a server's tools with their inputs and names the rest. On a very large server it names as many as fit, and the model can search the others.

## 6. Custom MCP servers (Settings > Integrations, "Add server")

A user adds any MCP URL with headers or OAuth.

- **Needs:** `MCP_ENCRYPTION_KEY`. Rotating it forces every user to reconnect.
- **Verify:** add a public MCP server, press Test, then use it in chat.
- **Finishing a sign-in:** the provider returns to `https://<deployment>.convex.site/mcp/oauth/callback`, which sends the browser on to `<app origin>/connectors/verify`. The sign-in finishes on that page, and only for the person who started it. `SITE_URL` has to be the address people open the app at.
- **Changing an address:** a saved header value or sign-in only goes to the exact address it was saved for. At a new address, Test and Save ask for the value again, and a server that uses OAuth has to be connected again.
- **When Connect fails,** the message says why. Three of them need more than another try:
  - **"This server's sign-in details are for a different address."** The usual cause is an older address that ends in `/sse`. Use the one in the vendor's current docs, which usually ends in `/mcp`.
  - **"This service only lets approved apps sign in."** Only an API key works, if the vendor has them. We don't ask vendors to approve FES AI (level 3).
  - **"This server doesn't offer OAuth."** Remove the server and add it again with Headers.
- **Limits:** a paid feature.
