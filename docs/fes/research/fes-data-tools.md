# FES data tools: the read-only surface FES AI calls

Research, not a build. Counts come from read-only SELECTs on FES Directory's Supabase Postgres on 22 Dec 2026. Nothing in fes-app or the database was changed. The tested SQL is in `research/sql/`.

**TL;DR.** Add 8 read-only tools to fes-app's existing public MCP server (`/mcp`) as oRPC procedures. FES AI holds only the URL and a tool allowlist. The data is small (193 published companies, 214 public locations) with gaps the tools must state: coverage is **unknown for every company today** (no service area is published), hours exist for 13% of locations, and there are no parts counter flags or credentials.

## 1. Data inventory

"Published" here means `Tool.status = 'Published'`, which is the filter fes-app uses everywhere (`publiclyListedToolFilter`). The brief says `publishedAt IS NOT NULL`. That gives 194 rows, not 193: one non-published row has a publish date. Use the status.

| Table | Rows | Notes |
|---|---|---|
| Tool | 249 | 193 Published, 55 Draft, 1 Pending |
| Location | 388 | 214 public, of published companies |
| ContactPoint | 475 | all purpose `main`; 414 phones, 58 emails |
| Brand / BrandAlias | 290 / 5 | 67 with an owner; 0 locator URLs |
| Relationship | 1,244 | 1,071 from published companies |
| ServiceArea (+State/County/Zip) | 39 (15/69/14) | **all `candidate`, 0 `published`** (36 companies) |
| TerritoryUnit / Category / Tag | 12 / 7 / 302 | MAFSI regions; each brand has a tag |
| SourceRecord | 919 | 28 sources, fetched 14 to 22 Dec 2026 |
| Credential / Program / EquipmentModel / Part | 0 | empty |
| Capability | 366 | all `candidate` |
| Suppression | 0 | blocks keys at import time |
| ZipCentroid / ZipCounty / PlaceCentroid / County | 33,791 / 46,960 / 32,363 / 3,234 | geo lookups |

Published companies by type: Service Companies 94, Manufacturers 43, Dealers & Distributors 26, Manufacturer Reps 20, Parts Suppliers 15, Consultants 10, Associations 9. A company can have more than one type.

How complete the key fields are, for published companies and their public locations:

| Field | Coverage | What the tools must do |
|---|---|---|
| Lat/lng (`Location.geo`) | 188 of 214 locations; 161 of 193 companies | 6 companies have no public location. No pin means no distance. |
| Street / Phone | 201 of 214 / 189 of 193 companies | |
| Email | 58 contact rows, 61 `Tool.email` | Role addresses only (`isPublicEmail`), as `mailto:` |
| Hours | 28 of 214 (13%), all Jackson WWS | Free text `{"asPublished": "M - F 8:00a - 5:00p"}`. Else "Hours not confirmed". |
| Parts / service counter | 0 / 0 | No `has_parts_counter` yet. Use the Parts Suppliers type or `stocks_parts`. |
| Published service areas | 0 companies | Every coverage answer is `unknown` for now. |
| Brands | 90 of 193 have any link (mean 4.7, median 0, max 65); Service Companies 69 of 94 | Empty means "No brands on file". |
| OEM "Listed by" | 30 companies, 54 links, all Jackson, all per location | |
| `Tool.verifiedAt` | 0 | Never say "verified". |

Live brand links from published companies, by kind and `assertedBy`:

| Kind | assertedBy | Links |
|---|---|---|
| services_claimed | company_says | 385 (4 ended) |
| represents | issuer (MAFSI, by region) | 280 |
| represents | company_says | 160 |
| sells | company_says | 96 |
| oem_listed_service | issuer | 54 |
| member_of | issuer (CFESA, MAFSI, FCSI) | 49 |
| stocks_parts | company_says | 45 |
| authorized_partner | issuer | 2 |

Every link has a `sourceRecordId`.

## 2. Tool surface (8 tools)

All `readOnlyHint: true`. Public records only: `status = 'Published'`, `isPublic`, live links (`endedAt IS NULL`), published areas, role emails. Brand text matches slug, name or alias.

Shared types:

```ts
const Evidence = z.object({
  label: z.string(),       // "Listed by Jackson" | "Company says" | "MAFSI rep list" | "CFESA member"
  assertedBy: z.enum(["issuer", "company_says", "owner_submitted", "admin", "third_party"]),
  source: z.string().nullable(),     // SourceRecord.source, e.g. "jackson_wws"
  sourceUrl: z.string().url().nullable(),
  seenAt: z.string().date().nullable(), // Relationship.lastSeenAt or SourceRecord.lastSeenAt
})
const Coverage = z.object({
  state: z.enum(["covered", "edge", "not_listed", "unknown"]),
  reason: z.string(),  // "Serves Alameda County, CA" | "Area listed doesn't include this ZIP" | "Coverage not confirmed"
  via: z.enum(["zip", "county", "radius", "state"]).nullable(),
  evidence: Evidence.nullable(),
})
const Hours = z.discriminatedUnion("state", [
  z.object({ state: z.literal("as_published"), text: z.string(), openNow: z.enum(["open", "closed", "unknown"]), evidence: Evidence }),
  z.object({ state: z.literal("not_confirmed"), text: z.literal("Hours not confirmed") }),
])
const CompanyCard = z.object({
  slug: z.string(), name: z.string(), types: z.array(z.string()), url: z.string().url(),
  place: z.string().nullable(), miles: z.number().nullable(), phone: z.string().nullable(),
  listedBy: z.array(z.string()), cfesa: z.boolean(), brands: z.array(z.string()),
  coverage: Coverage.optional(), // only when a place was given
})
```

Evidence labels follow `lib/fes/profile.ts`. Only an issuer-asserted `oem_listed_service` link may read "Listed by {brand}". `services_claimed` reads "Company says it services {brand}". Nothing reads "authorized" unless a document backs it.

| Tool | Input | Output |
|---|---|---|
| `search_companies` | `{ query?: string, type?: CategorySlug, brand?: string, near?: { zip } \| { lat, lng } \| { place: "Fresno, CA" }, radiusMiles?: 5..250 = 50, openNow?: boolean, limit?: 1..25 = 10 }` | `{ results: CompanyCard[], notes: string[], hasMore }` |
| `nearby` | `{ zip: string, type?: CategorySlug = "service-companies", radiusMiles?: 50, limit?: 20 }` | `{ origin: { label, lng, lat }, results: CompanyCard[] }` (coverage first, then distance; uses query 1) |
| `get_company` | `{ slug }` | `{ company, locations: { id, kind, address, lng, lat, phone, hours: Hours }[], contacts: { phone, email, purpose }[], brands: { brand, relation, evidence: Evidence }[], memberships: Evidence[], serviceAreas: { kind, summary, evidence }[], credentials: [], sources: Evidence[], family: { parent, children } }` |
| `check_coverage` | `{ slug, zip }` or `{ slug, place }` | `{ coverage: Coverage, nearestBranch: { label, miles } \| null }` |
| `find_by_brand` | `{ brand, relation?: "services" \| "listed_by" \| "reps" \| "parts" \| "sells", state?: "CA", near?: { zip } }` | `{ brand: { slug, name }, results: (CompanyCard & { evidence: Evidence[] })[] }` (issuer evidence first; uses query 2) |
| `list_brands` | `{ query?: string, limit?: 50 }` | `{ brands: { slug, name, owner, counts: Record<RelationKind, number> }[] }` |
| `get_brand` | `{ slug, state?: string }` | `{ brand, owner, aliases, servicers: { listedBy, companySays }, repsByRegion, partsSources, dealers, nearbyUnknown? }` |
| `compare_companies` | `{ slugs: string[2..4], zip?: string }` | `{ rows: { field, values: (string \| "Not on file")[] }[] }` with fields: types, distance, coverage, phone, hours, brands in common, Listed by, memberships, sources |

`search_companies` never drops results for a filter the data can't answer. It adds a note instead, such as "Hours on file for 3 of 14 results; 11 unknown".

Examples (real data):

- `nearby({ zip: "94539" })`: 16 companies within 50 mi. First: United Service Technologies, Fremont, 3.4 mi, Listed by Jackson, "Coverage not confirmed".
- `check_coverage({ slug: "east-bay-refrigeration", zip: "94539" })`: `unknown` today. Once its candidate county area is published: `covered`, "Serves Alameda County, CA".
- `find_by_brand({ brand: "Hobart" })`: 19 companies. Ignite Foodservice Solutions: "MAFSI rep list" (issuer). Bay Master Appliance: "Company says" (company_site).

## 3. Where to host it

| | (a) Inside fes-app at `fes.directory/mcp` | (b) Separate service in public fes-ai |
|---|---|---|
| Already there | Stateless MCP handler; public audience with Redis rate limits (1,000 per address, 20,000 site-wide per hour, `config/mcp.ts`); tool-call analytics. A procedure with a guest permission and `meta.mcp` joins `/mcp` automatically (`server/mcp/registry.ts`). | Nothing: build server, pooling, rate limits. |
| Data owner | One. Honesty rules (`status`, `isPublic`, issuer-only "Listed by") stay in one codebase. | Two copies of every rule, which drift. |
| Dirstarter license | Safe: no code leaves the private repo; fes-ai holds a URL. | Read-only role is fine, but coverage and geocode logic must be rewritten. A "public JSON API" is (a) plus extra steps. |
| Deploy | Ships with fes-app (Vercel `sfo1`). | One more service and a DB secret in a second place. |
| Caching | `cacheLife` for brands and profiles; coverage stays `no-store`. | Build your own. |

**Recommendation: (a).** Add a `server/fes-ai/` router: `permission: "search.read"` plus `meta.mcp` per procedure, so the tools land on public `/mcp`. FES AI allowlists the 8 tools, so the model never sees Dirstarter's `search_tools`/`get_tool` ("tools" wording). If that feels fragile, add a third audience at `/mcp/fes` (a few lines in `registry.ts`, one route). Give FES AI's server a higher limit or a key so busy chats don't hit the per-address cap.

## 4. Existing fes-app code to reuse

- `server/map/coverage.ts` `findCoverage(origin, place)`: coverage for all companies in one PostGIS query. Backs `check_coverage` and `nearby`.
- `lib/fes/map/coverage.ts`: `matchArea`, `buildCoverage`, `KIND_RANK` and the plain-words reasons (pure, tested).
- `server/map/geocode.ts` `resolveMapSearch(q)`: ZIP, "City, ST" or address via ZipCentroid, PlaceCentroid, ZipCounty, then Census.
- `server/map/queries.ts`: `findMapLocations` (cards with the issuer-only `oems` rule), `findUnmappedLocations`, `findCompanyMap`.
- `lib/fes/map/search.ts` (`haversineMiles`), `lib/fes/map/filters.ts` (`matchesFilters`).
- `server/tools/profile.ts` `findCompanyProfile`, `relationshipSelect`, `groupLinesByRegion`: backs `get_company`.
- `server/brands/queries.ts` `findBrandIndex`, `findBrandPage`: map 1:1 to `list_brands` and `get_brand`.
- `lib/fes/profile.ts`: `getPublicContacts`, `isPublicEmail`, `telHref`, `checkedLine`, `listedByEmptyText`.
- `server/tools/queries.ts` `toolTextSearch` (via `server/search/router.ts`): text search for `search_companies`.
- `server/map/rate-limit.ts`: per-IP limiter for coverage lookups.

## 5. The three hardest queries, tested

All ran in `BEGIN READ ONLY` from this Mac. Times: server execution (`EXPLAIN ANALYZE`) / psql round trip.

**Query 1: nearby with coverage** (`sql/q1_nearby.sql`). ZIP to centroid, counties and states. Closest public location per published company via `ST_DWithin`. Each published area is tested by kind. `edge`: the ZIP reaches a county the area leaves out, or the point is in the outer 10% of a radius. All areas miss: `not_listed`. No areas: `unknown`. 1.2 ms / 21 ms warm (247 ms cold). ZIP 94539, 50 mi: 16 companies, all `unknown`. Pointed at `candidate` areas to exercise the logic, 4 came back `covered` (2 state, 2 county). With 388 rows Postgres scans Location; `Location_geo_idx` (GiST) is ready for growth.

```sql
CASE a.kind
  WHEN 'zip'    THEN EXISTS (SELECT 1 FROM "ServiceAreaZip" sz WHERE sz."areaId" = a.id AND sz.zip = p.zip)
  WHEN 'county' THEN EXISTS (SELECT 1 FROM "ServiceAreaCounty" sc WHERE sc."areaId" = a.id AND sc."countyFips" = ANY (p.fips))
  WHEN 'state'  THEN EXISTS (SELECT 1 FROM "ServiceAreaState" ss WHERE ss."areaId" = a.id AND ss."stateCode" = ANY (p.states))
  WHEN 'radius' THEN ST_DWithin(al.geo, p.g, a."radiusMiles" * 1609.344)
END
```

**Query 2: brand filter with evidence** (`sql/q2_brand.sql`). Brand by slug, citext name or alias; live links from published companies joined to SourceRecord and region; `json_agg` evidence, issuer first, plus a `listed_by_oem` flag. 0.9 ms / 13 to 24 ms. "Hobart": 19 companies. "jackson" in CA: 9, Listed-by servicers first, then MAFSI reps.

**Query 3: open now across time zones** (`sql/q3_open_now.sql`). No time zone column and free-text hours. The query splits `asPublished` on `;`, normalizes day names and parses each part with one regex for the only format in the data (`M - F 8:00a - 5:00p`, `Monday - Friday 7a - 4p`, `M - Th ...; F ...`). It tests the time in the state's zone. Two-zone states (TX, TN, KY, FL, OR, IN, MI) are tested in both; if they disagree, or the text doesn't parse, the answer is `unknown`. 14 ms / 21 ms. Tuesday 10:30 PT: all 28 `open`. 15:10 PT: CA, NV, WA, OR, MT, NM `open`, the rest `closed`. 13:30 PT: Knoxville, Chattanooga, Orlando `unknown`. Orlando is Eastern, so a per-state longitude split or a zone polygon table would settle it. Better long term: store parsed hours and a zone on Location at import.

## Gaps to raise with the FES Directory owner (FYI, not blockers)

1. Publishing the 39 candidate service areas makes `check_coverage` useful. Until then: "Coverage not confirmed".
2. `hasPartsCounter`, credentials and non-`main` contact purposes are empty. Keep them out of tool inputs.
3. Suppression acts at import (0 rows). The status filter covers reads; an anti-join on `Suppression.key` is cheap if a read-time guarantee is wanted.
