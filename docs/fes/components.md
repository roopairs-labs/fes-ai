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
| `BrandResults` | `result: FesResultFor<"fes_brands">` | `list_brands`: brand tiles with link counts. `get_brand`: owner, aliases, then Listed by / Company says / Reps by region / Parts / Dealers sections. |
| `CompareTable` | `result: FesResultFor<"fes_compare">` | Field column plus 2 to 4 company columns. "Not on file" renders muted. Scrolls sideways on narrow screens. |
| `FesCardState` | `kind`, `pending`, `error` | Shared frame for streaming (skeleton rows) and error (warm notice with the readable message). |

## States

Each component handles these. "n/a" means the state can't happen for that tool.

| State | ListingResults | CompanyPanel | CoverageCheck | BrandResults | CompareTable |
|---|---|---|---|---|---|
| streaming (`pending`) | 3 skeleton cards | spinner while loading | skeleton line | skeleton tiles | skeleton rows |
| error | warm notice, message from the client | warm notice in the panel | warm notice | warm notice | warm notice |
| empty | "No companies matched." plus server notes | each tab says what is not on file | n/a | "No brands matched." / "None on file" per section | "Not on file" cells |
| one | single card, no "Show all" | n/a | n/a | one tile | n/a (min 2) |
| many | 6 shown, "Show all N" | many locations and brands, brand filter | n/a | grid wraps | 4 columns |
| long names | name wraps to 2 lines, then clips | header wraps | name wraps | tile clips with title | header cell wraps |
| missing hours | "Hours not confirmed" | per location "Hours not confirmed" | n/a | n/a | "Not on file" |
| unconfirmed coverage | pill "Coverage not confirmed" (state `unknown`) | Coverage tab: "Coverage not confirmed" | state `unknown` reads "Coverage not confirmed" | n/a | value from server |

## Honest-label rules (enforced in render tests)

- "Listed by {brand}" only for issuer evidence. Company-asserted brands read "Company says".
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
