# @fes/connectors

Typed connectors for public commercial food equipment locators: OEM service networks, dealer and rep lists, and trade directories. Every connector returns the same `Listing` shape with an honest evidence label such as "Listed by Rational".

This package only exports an API. The native chat tools and the MCP server call it. It holds no Dirstarter code and no secrets.

## Use

```ts
import { createConnectorClient, search } from "@fes/connectors";

const result = await search({ zip: "94122", brand: "Rational", radiusMiles: 50 });
result.results; // Listing & { distanceMiles }, nearest first
result.sources; // per connector: ok (count), skipped (reason) or error (message)

// One client per process keeps robots.txt, rate limits and full lists cached.
const client = createConnectorClient({ cacheTtlMs: 6 * 60 * 60 * 1000 });
await client.run("alto-shaam", { lat: 37.76, lng: -122.48 });
```

`search` takes a ZIP or a lat/lng, plus optional `brand`, `kind` (`service_agent`, `dealer`, `parts`, `rep`, `corporate`) and `radiusMiles` (default 50, max 250). A ZIP is turned into a point with Zippopotam unless you pass `geocodeZip`. Rows without coordinates are left out, since they cannot be placed inside the radius. A brand filter skips brand-agnostic sources such as CFESA, because they do not say which brands a member covers.

## In the FES AI chat

The chat calls this package through one native Convex tool, `manufacturer_locator` (`packages/backend/convex/fes/locator.ts`), for when FES Directory has nothing for a brand and place. It takes a brand and a ZIP (or "City, ST", resolved to a ZIP with Zippopotam) and returns service agents only.

- **Sources on or off**: `packages/backend/convex/fes/locatorConfig.ts`. Only sources marked `allowed` below are on (CFESA, True, Alto-Shaam, Pitco, Southbend, Rational, Ice-O-Matic, Jackson). An `unclear` source stays off pending a terms check. A test fails if an unclear source is switched on without changing its terms entry here, or if the set of sources that are on changes without the test changing too.
- **Labels**: a row from a manufacturer's own locator reads exactly "Listed by <manufacturer>". A CFESA row reads "Per CFESA" and is shown whatever brand was asked, since CFESA does not say which brands a member covers. Coverage and hours always read "Coverage not confirmed" and "Hours not confirmed", because no source publishes them.
- **Cache**: answers, full lists, geocodes and each site's robots.txt live 24 h in the Convex `connectorCache` table (`ConnectorClientOptions.store` and `PoliteHttpOptions.robotsStore`). A partial answer (a source failed) is not cached. A load that fails or is stopped gives its lease back, so the next ask loads at once instead of waiting it out.
- **Rate limit**: every request first claims a slot in the Convex `connectorHostSlots` table, so all actions together send at most one request per 2 s to any host, on top of robots.txt Crawl-delay. The User-Agent is `USER_AGENT` above.
- **A source that could not be reached**: the other sources still answer. The card names the maker, says its companies are missing and points to the maker's website or phone, and the model gets the locator's page to link. A host that turned us away is left alone for every chat (see `PoliteHttp` below), so the next ask sends it nothing. The ZIP lookup is the exception: no ask can be answered without it, so each ask tries it again.
- It never writes FES Directory data.

## Connectors and terms

| id | Source | Mode | Kinds | Terms |
|---|---|---|---|---|
| `cfesa` | CFESA member directory (Directorist REST) | full list | service_agent | allowed |
| `alto-shaam` | Alto-Shaam How to Buy (`RsdListing/GetData`) | full list | service_agent, dealer, rep | allowed |
| `true-mfg` | True service locator (WP Store Locator) | near point | service_agent | allowed |
| `pitco` | Pitco ASAP locator (generic Bullseye client) | near ZIP | service_agent | allowed |
| `southbend` | Southbend service agents (Bullseye, shared with Crown; Southbend category only) | near ZIP | service_agent | allowed |
| `rational` | Rational Service Partner (`servicepartnerjson.json`) | full list, US, Canada and Mexico only | service_agent | allowed |
| `ice-o-matic` | Ice-O-Matic Find a Service Technician (Store Locator Widgets JSON) | full list | service_agent | allowed |
| `jackson` | Jackson Find a Service Agent (embedded `markers[]`) | full list | service_agent | allowed |
| `hobart`, `vulcan`, `traulsen` | ITW Food Equipment Group Terms of Use ban republishing or storing site material without consent | | | blocked |
| `hoshizaki` | Hoshizaki Website Terms of Use ban reproducing or republishing content, including data compilations | | | blocked |
| `frymaster`, `garland`, `cleveland`, `delfield`, `scotsman`, `beverage-air` | Welbilt Terms of Use ban "any robot, spider or other automatic device" | | | blocked |
| `welbilt-kitchencare`, `parts-town`, `allpoints`, `webstaurantstore`, `henny-penny`, `middleby-advantage` | | | | blocked |

On 2026-12-27 Bullseye's config host (`wswrapper.bullseyelocations.com`, behind `pitco` and `southbend`) answered 403 to this client from a cloud machine. The cause is not known, and production may see the same.

Not built, and why: Manitowoc Ice (unclear: the site's "Terms of use" link is app terms and its legal link goes to Pentair, whose website terms ban robots; the locator is an ASP.NET postback, not a data endpoint) and Continental (terms allow it, but the locator is one PDF per state with no coordinates). Every verdict, with the clause quoted and its URL, is in [`docs/fes/research/locator-terms-2026-12-23.md`](../../docs/fes/research/locator-terms-2026-12-23.md). Parts retailers are never a source.

The stance, recorded per connector in code:

- **allowed**: robots.txt allows the path and the terms have no anti-automation clause.
- **unclear**: robots.txt allows the path, but the terms that apply could not be pinned down. Unclear is not permission. Re-check before switching on.
- **blocked**: the terms ban automated access or reuse of the data, or robots.txt disallows the path. A blocked source has no fetch code, and `getConnector` / `client.run` throw `ConnectorBlockedError` for it. The reason is in `src/registry.ts`.

Every request goes through `PoliteHttp`: a User-Agent that names FES AI and links here, a 15 s timeout, at most 4 MiB of an answer read, robots.txt read before the first request to each host (cached for 24 h), and requests to one host spaced by max(1 s, Crawl-delay). Hosts with Crawl-delay 10 (True) therefore take about 10 s when their robots.txt has to be read first. Clients that share a `robotsStore` read it once between them. Only the file itself, or a 404 or 410 for it, is shared. After anything else (a 403, a 5xx, an HTML page in its place) the next client asks for it again. Errors never echo a key from a URL. A host that answers 401, 403 or 451 is left alone for an hour, and one that answers 429 for a minute. A Retry-After on a 429 or 503 sets the time instead. Clients that share a `store` share that memory. Nothing here works around a refusal. Full lists and the Bullseye page config are cached per client (6 h by default).

Sign-in portals may run only under the user's own login. They are out of scope for this package today.

## Add a connector

1. Read the site's robots.txt and terms. If either forbids automation, add a `blocked(...)` entry to `BLOCKED_SOURCES` with the reason and stop.
2. Watch the public page's own network calls and copy that request. Do not invent parameters.
3. Create `src/connectors/<id>.ts` with three exported parts: a request builder (URL and options), a zod parser (`parseWith`) that is the only place raw data is trusted, and a normalizer to `Listing[]` with an evidence label in the source's own words. Compose them in a `Connector` with `terms`, `brands`, `kinds`, `coverage` and `needsZip`. Wrap full-list loads in `ctx.cached`.
4. For a locator hosted on Bullseye, call `bullseyeConnector({...})` with the subdomain and interface name instead. The search key is read at runtime and must never be committed.
5. Add a capture step to `scripts/capture-fixtures.ts`, run it once, and check the fixture for keys and emails. Add the route to `test/fixture-transport.ts` and a row to `fixtures/SOURCES.md`.
6. Register it in `CONNECTORS` and add tests that assert real values from the fixture.

```sh
bun run typecheck
bun test
```
