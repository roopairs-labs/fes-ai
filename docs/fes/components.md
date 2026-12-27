# FES result components

The chat renders FES Directory results as cards. Every value comes from the tool result saved on the message phase (`convex/fes/schemas.ts`). The model never types a number, hour, ZIP or label into these components.

Code lives in `apps/v2/components/thread/fes/`. Fixtures are in `apps/v2/test/fixtures/fes.ts`. The dev-only gallery at `/debug/fes` renders every state below through `PhaseCards`, each inside a `data-fixture` wrapper for Playwright. `components/thread/fes/fes-cards.test.tsx` (run `bun test components/thread/fes` in `apps/v2`) renders the same fixtures to HTML and checks the honest-label rules. `packages/backend/tests/fes.test.ts` parses every fixture with the zod contract.

## Phase kind to component

| Phase kind | Tools | Card | Side panel |
|---|---|---|---|
| `fes_listings` | `search_companies`, `nearby`, `find_by_brand` | `ListingResults` of `ListingRow` | `map` (opens itself on wide screens), `company` |
| `fes_company` | `get_company` | `CompanyCard` (summary row) | `company`, with the loaded profile |
| `fes_coverage` | `check_coverage` | `CoverageCheck` | `company`, `map` (Show on map) |
| `fes_brands` | `list_brands`, `get_brand` | `BrandResults` | none |
| `fes_compare` | `compare_companies` | `CompareTable` | `map` (Show on map) |

FES renderers register in `components/thread/fes/renderers.tsx`, keyed by phase kind (`satisfies Record<FesPhaseKind, PhaseRenderer>`, so a missing kind fails typecheck). `phase-cards.tsx` looks every kind up in one registry map instead of a switch.

## Props

| Component | Props | Notes |
|---|---|---|
| `ListingResults` | `result: FesResultFor<"fes_listings">`, `animate: boolean` | Header line from the tool: "Near {origin}", "{brand}", or the query. Notes from the server show under the list. More than 6 results collapse behind "Show all N". |
| `ListingRow` | `card`, `index`, `selected`, `unmapped`, `onSelect`, `onOpenProfile` | Compact row: number matching its map pin, name, place, miles and hours on one line, Listed-by evidence and coverage pill, icon actions Call (`tel:`) and Open profile. Clicking the row highlights the company on the map. "Location not mapped" once the lookup finds nothing to pin. |
| `CompanyCard` | `result: FesResultFor<"fes_company">` | Name, types, place, location count, Open profile. Opens the panel with data already loaded. |
| `CompanyPanel` | `slug: string`, `profile?: GetCompanyOutput` | Loads `api.fes.actions.getCompany` when `profile` is missing. Tabs: Overview, Brands and services, Coverage and locations, Credentials, Company. |
| `CoverageCheck` | `result: FesResultFor<"fes_coverage">` | Big state line, reason, nearest branch, evidence. Company name falls back to the slug. |
| `BrandResults` | `result: FesResultFor<"fes_brands">` | `list_brands`: brand tiles with link counts, and a line under them when more brands match. `get_brand`: owner, aliases, then Listed by / Company says / Reps by region / Parts / Dealers sections. Under the page: the state it is limited to, then the server's notes. |
| `CompareTable` | `result: FesResultFor<"fes_compare">` | Field column plus 2 to 4 company columns. Cells go through `compare-cells.ts`, so they read like the other cards. What the directory doesn't know renders muted. Scrolls sideways on narrow screens. |
| `FesCardState` | `kind`, `pending`, `error` | Shared frame for streaming (skeleton rows) and error (warm notice with the readable message). |

## States

Each component handles these. "n/a" means the state can't happen for that tool.

| State | ListingResults | CompanyPanel | CoverageCheck | BrandResults | CompareTable |
|---|---|---|---|---|---|
| streaming (`pending`) | 3 skeleton cards | spinner while loading | skeleton line | skeleton tiles | skeleton rows |
| error | warm notice, message from the client | warm notice in the panel | warm notice | warm notice | warm notice |
| empty | "No companies matched." plus server notes | each tab says what is not on file | n/a | "No brands matched." / "None on file" per section | "Not on file" cells; "Nothing on file to compare." with no rows |
| one | single card, no "Show all" | n/a | n/a | one tile | n/a (min 2) |
| many | 6 shown, "Show all N" | many locations and brands, brand filter | n/a | grid wraps | 4 columns |
| long names | name wraps to 2 lines, then clips | wraps; the title bar clips with title | name wraps | tile wraps | header cell wraps |
| missing hours | "Hours not confirmed" | per location "Hours not confirmed" | n/a | n/a | "Not on file" |
| unconfirmed coverage | pill "Coverage not confirmed" (state `unknown`) | Coverage tab: "Coverage not confirmed" | state `unknown` reads "Coverage not confirmed" | n/a | value from server |

## One fact, one reading

The same fact reads the same on every card. The helpers are in `fes-format.ts` and `fes-ui.tsx`, and `card-facts.test.tsx` checks them against the recorded answers in `docs/fes/mcp-transcripts` (`test/fixtures/fes-recorded.ts`). A new card uses these instead of printing the field.

| Fact | Use | Reads as |
|---|---|---|
| Phone | `PhoneLink`, or `formatPhone` with `telHref` | "(714) 630-3569", a call link. An extension shows but is never dialled. What can't be dialled shows as plain text. |
| Distance | `formatMiles` | "3.4 mi" under ten, then whole miles |
| Hours | `hoursLine` | as published, or "Hours not confirmed". Never open or closed now. |
| Coverage | `coverageText` | the directory's reason, or "Coverage not confirmed" |
| Source | `sourceName`, `uniqueSources` | a name, never an id like `jackson_wws`, and once per source |
| Who said it | `evidenceText` | "Listed by Jackson", "Company says it services Hobart", "Per CFESA member directory" |
| Brand owner | `ownerLine` in `brand-results.tsx` | "Owned by Ali Group", or "Owner not on file". Nothing when the brand is its own company. |

A missing fact is said, not skipped: "No locations on file", "Not on file". An empty result says what to try next (`empty-copy.ts`).

Long text wraps on the company, coverage, compare and brand cards and in the profile, so the city or count at the end of a line is never lost. Two places still shorten: the profile's header, and its Overview tiles, which open the full tab. Inside the profile, size layouts by container (`@lg:`), not screen (`sm:`): the side panel is about 420px wide on a desktop.

## Honest-label rules (enforced in render tests)

- "Listed by {brand}" only for issuer evidence. A company's claim opens with "Company says".
- "On manufacturer's locator" and "Manufacturer listings" count only `listed_by` links with issuer evidence (`isManufacturerListing`). A MAFSI rep list is issuer-backed but is not a manufacturer's list.
- Never "verified" or "authorized".
- Hours show as published, else "Hours not confirmed". Never a guessed time.
- Coverage `unknown` reads "Coverage not confirmed".
- Contact is `tel:` and `mailto:` only. Source links open only `http(s)` URLs.

## Tokens

Cards use Whirl's existing classes (`bg-card`, `border-border`, `text-muted-foreground`, `rounded-lg`) and the `--fes-*` variables from the token contract with literal fallbacks, for example `text-[var(--fes-green-text,#177A4F)]`. W1 maps the variables in `globals.css`, light and dark. One dark button per card at most (Call).

## Results map

`components/thread/fes/map/`. A fresh listings result opens the `map` side panel on screens 1024px and wider, where the list stays readable beside it. On a smaller screen the list's Map button opens it, and on a phone it is the full-screen sheet. Coverage and compare cards have "Show on map".

- Tiles and styles: OpenFreeMap (`positron` light, `dark` dark). Free, no key. MapLibre GL loads only when a map opens (`next/dynamic`), and its worker ships as an asset via `setWorkerUrl`.
- Coordinates: FES listing cards carry none today. `companyCardSchema` accepts optional `lat`/`lng` so they pass through once the directory sends them. Until then `lib/fes-locations.ts` looks each company up with the existing `api.fes.actions.getCompany` action (4 at a time, cached, max 200 entries) and `pickLocation` pins the location nearest the searched place, else the one in the card's city, else the headquarters.
- Selection is shared by the list and map (`lib/fes-map-selection.ts`): a row click moves the map to its pin, a pin click highlights and scrolls to its row. The floating card offers Call and Open profile; the profile panel then shows "Back to map".
- Companies with nothing to pin are listed in the panel footer and on their rows as "Location not mapped".
