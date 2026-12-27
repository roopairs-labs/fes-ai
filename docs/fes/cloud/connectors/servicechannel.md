# ServiceChannel v3 REST: integration plan (partial)

> **PARTIAL, NOT REVIEWED.** Work stopped on 27 Dec 2026 before this plan was
> finished. Research only: no account, app, key or API call was made. The pick
> at the end is provisional.

Builds on `docs/fes/servicechannel-connector.md` (23 Dec 2026) and backlog item
68: one shared work-order shape that plugs into the existing Field Service MCP.
Sources are linked by number and were read on 27 Dec 2026. "SB2" is
ServiceChannel's Sandbox2 environment.

## What changes from the existing plan

Still right: the OAuth endpoints, Basic client auth, 600-second access tokens,
30-day refresh tokens [1], and who can register an app (a subscriber Super Admin
or a provider account with admin rights) [2].

Needs correcting:

- It says no OAuth scopes are documented. Token responses do list scopes, such
  as `WorkOrderRead`, `WorkOrderCreate`, `WorkOrderStatusChange` and
  `NotesRead` [3]. The authorize call documents no scope parameter [1], so do
  not assume we can ask for fewer.
- It asks whether refresh tokens rotate. The refresh example returns a different
  refresh token from the one sent [1]. Save the new one every time.
- It assumes no dependence on a paid API plan. ServiceChannel sells API access to
  providers, so the Service Company has to hold it, even if FES AI pays nothing.

Missing from it: rate limits, the duplicate-write rule, production read lag, and
equipment (ServiceChannel calls these assets).

## Sign-in

- Use the authorization code grant. FES AI never collects a ServiceChannel
  password.
- The authorize call documents only `redirect_uri`, `client_id` and
  `response_type` [1]. Our flow also sends `state` and PKCE. Test both in SB2
  before relying on them.
- Each Service Company registers its own app and gives FES AI the client ID and
  secret. The app limit is per `client_id`, so each company gets its own 300
  requests a minute; one shared FES AI app would split 300 across everyone.
  ServiceTitan's integration also has the customer create an API user and a
  client key and secret [4].
- For brands with several accounts, a second token call carries `subsidiary_id`.
  The documented first step uses a username and password [1]. Whether it works
  after an authorization code sign-in is not stated.

What the customer has to arrange first:

- Their ServiceChannel representative adds the Integration section. Only
  Provider Automation Admin users can see and manage it [5].
- Each subscriber sets permissions per provider. The ones for creating work
  orders, changing the scheduled date, and check-in and check-out apply to API
  requests too [5], so the same connector will behave differently per client.
- Providers usually cannot set a billable status. By default those are
  `COMPLETED` and `COMPLETED/CONFIRMED` [6].

## Endpoints we would use

Subscribers and providers can both use these, according to the v3 reference [7].

| Need | Call |
|---|---|
| List work orders | `GET /odata/workorders` with `$filter`, `$select`, `$skip` |
| Read one work order | `GET /workorders/{workorderId}` |
| Read and add notes | `GET` and `POST /workorders/{workorderId}/notes` |
| Change status | `PUT /workorders/{workorderId}/status` (`Status.Primary`, `Status.Extended`, `Note`) |
| Create a work order | `POST /workorders` |
| Find a location | `GET /locations`, `GET /locations/{locationId}` |
| Find equipment | `GET /assets/{assetId}`, `GET /assets/locations/{locationId}`, `POST /assets/searchassets` |
| Repair history | `GET /assets/{assetid}/assetwohistory` |
| Parts on a work order | `GET /workorders/{workorderId}/parts` |

- OData returns the last 90 days unless the filter says otherwise, allows at most
  365 days back from today by `CallDate`, and pages by 50 [7].
- The example `@odata.nextLink` starts with `http://` [8], and plain HTTP calls
  get a 400 [9]. Rewrite it to `https://` and check the host before following it.
- Webhooks cover work orders, invoices and proposals. Event names, signing and
  retry rules still have to be written up here.

## Limits the client must handle

| Rule | What to do |
|---|---|
| Production: 300 requests a minute per app, 600 per company. SB2: 40 and 80. Can change without notice [10] | Budget per `client_id` and per company |
| One token request every 5 seconds per user, then 429 [10] | One refresh at a time per user |
| `Retry-After` is an HTTP date, and can also come on a successful response as advice to slow down [10] | Parse a date, not seconds |
| An identical POST or PUT within 10 seconds of a success gets 406, with the first response in `ProcessedRequestInfo` [9] | Treat it as success and read that response |
| No duplicate protection is described after those 10 seconds [9] | Look for the work order before retrying a create |
| Production reads can lag writes by up to 30 seconds, so a new record can return 404 [11] | Retry the read, never the create |
| SB2 is shared and resets every weekend [11] | Keep no lasting test data there |

## Mapping to FES AI

FES AI has no equipment table. Equipment is a text field with optional brand and
model on a service request (`packages/backend/convex/serviceRequests/tables.ts`),
so asset records have nowhere to land until one is designed. The matches below
are proposals.

| FES AI service request | ServiceChannel | Gap |
|---|---|---|
| `company` | `ContractInfo.ProviderId` | We hold a name and slug, not their id |
| `equipment`, `brand`, `model` | `AssetId` | Needs an asset lookup, or stays as text |
| `problem` | `Description` | Confirm the field in the create guide |
| `urgency` | `Priority`, `Category` | The docs' example is "P2 - 8 Hours" [8]; assume names vary by customer |
| `siteName`, `zip` | `ContractInfo.StoreId` or `LocationId` | Needs a location lookup |
| `contactName` | `CallerName` | No field confirmed for `contactPhone` |
| `status` | `Status.Primary`, `Status.Extended` | Full status list not captured yet |
| `requestKey` | None confirmed | See the duplicate rules above |

## Cost and terms

- ServiceChannel advertises provider API access from $500 a month for fewer than
  500 work orders a year, with tiers by volume [12].
- A third-party guide dated 6 Nov 2026 lists $6,000 to $21,600 a year by tier,
  plus $1,000 setup, on a 3-year contract signed with ServiceChannel [13].
- Read earlier, wording not re-checked: a BuildOps offer of $500 once for
  providers with 250 or fewer work orders a year [14], and a clause in the API
  terms against using the service to build a competing product [15]. Someone with
  authority should read those terms before any live use.

## Fixtures and phases

Testable with synthetic fixtures alone: the field mapping, request building,
paging, and every row in the limits table. Not testable that way: `state` and
PKCE, `subsidiary_id` after an authorization code sign-in, per-client
permissions, and whether one app can serve several companies.

1. Agree the shared work-order shape with the item 68 owner and write fixtures.
2. Build the mapping and client against those fixtures.
3. Read-only check in SB2. This needs an account, so it needs a go-ahead first.
4. Read-only pilot with one Service Company that already pays for API access.
5. Notes and status changes, then creating work orders, each behind the existing
   approval card.

## Still to do

- Re-check the pricing, BuildOps and API terms wording against the pages.
- Add the asset fields, the full create body, the status list and webhook details.
- Size each phase.
- Get a second-model review.

## Provisional pick

**Build the ServiceChannel mapping and synthetic fixtures on the shared
work-order shape, and make no live calls until a Service Company that already
pays for API access connects its own app.** Live access depends on that company's
contract and on what each of its clients allows, so a live connector built now
could sit unused. The mapping and tests need no account, and the shared shape is
meant to serve the other work-order systems in item 68 too.

## Sources

1. https://developer.servicechannel.com/basics/general/authentication/
2. https://developer.servicechannel.com/basics/general/app-registration/
3. https://developer.servicechannel.com/basics/general/impersonation/
4. https://help.servicetitan.com/docs/servicetitan-integration-with-servicechannel
5. https://servicechannel.atlassian.net/wiki/spaces/SCUCP/pages/736496617/API%2BIntegration
6. https://developer.servicechannel.com/guides/wo/update-wo/
7. https://developer.servicechannel.com/swagger/index.html
8. https://developer.servicechannel.com/guides/wo/find-and-filter-wo/
9. https://developer.servicechannel.com/basics/general/requests/
10. https://developer.servicechannel.com/basics/general/throttling/
11. https://developer.servicechannel.com/basics/general/environments/
12. https://servicechannel.com/tools/integrate-your-systems-with-servicechannel/
13. https://bramnationweb.com/blog/servicechannel-api-integration
14. https://servicechannel.com/tools/all-new-fully-supported-integration/
15. https://servicechannel.com/wsi-terms-of-service/
