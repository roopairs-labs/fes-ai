import type {
  LocatorListing,
  LocatorOutput,
  LocatorResult,
} from "@whirl/backend/convex/fes/locatorTypes";
import type { MessagePhase } from "@/lib/messages";

import type { FesFixture } from "./fes";

/* manufacturer_locator phase fixtures. Names are made up; the shape is
   what convex/fes/locator.ts writes. Kept apart from FES_FIXTURES because
   these are not FES Directory tool results. */

const BASE = {
  coverage: "Coverage not confirmed",
  hours: "Hours not confirmed",
  website: null,
  kind: "service_agent",
  seenAt: "2026-12-22T18:00:00.000Z",
} as const;

const TRUE_ROW: LocatorListing = {
  ...BASE,
  id: "true-mfg:sunset refrigeration:1 main st",
  name: "Sunset Refrigeration",
  address: "1 Main St, San Francisco, CA 94122",
  miles: 2.4,
  phone: "(415) 555-0123",
  sourceUrl: "https://www.truemfg.com/service-locator/",
  source: "true-mfg",
  sourceName: "True service locator",
  label: "Listed by True",
  labelKind: "listed_by",
  detail: "Commercial",
};

const CFESA_ROW: LocatorListing = {
  ...BASE,
  id: "cfesa:golden gate kitchen service:1200 irving st",
  name: "Golden Gate Kitchen Service",
  address: "1200 Irving St, San Francisco, CA 94122",
  miles: 0.8,
  phone: null,
  sourceUrl: "https://cfesa.com/directory/golden-gate-kitchen-service/",
  source: "cfesa",
  sourceName: "CFESA member directory",
  label: "Per CFESA",
  labelKind: "per_cfesa",
  detail: "CFESA member",
};

/* A Bay Area answer whose rows carry coordinates, close enough together
   that the map groups them. The last row has none, like an answer saved
   before rows carried lat and lng. */
const BAY_ROWS: LocatorListing[] = [
  ["Mission Bay Refrigeration", "600 3rd St, San Francisco, CA 94107", 37.7786, -122.3893, 3.1, "true-mfg"],
  ["Dogpatch Cold Service", "900 Illinois St, San Francisco, CA 94107", 37.7599, -122.3874, 3.6, "true-mfg"],
  ["Sunset Kitchen Repair", "1200 Irving St, San Francisco, CA 94122", 37.7639, -122.4703, 0.8, "cfesa"],
  ["Inner Richmond Equipment", "400 Clement St, San Francisco, CA 94118", 37.7831, -122.4628, 1.4, "cfesa"],
  ["Oakland Foodservice Techs", "1 Broadway, Oakland, CA 94607", 37.7967, -122.2765, 9.8, "true-mfg"],
  ["Peninsula Reach-In Service", "100 El Camino Real, San Mateo, CA 94401", 37.5683, -122.3255, 15.2, "cfesa"],
  ["San Jose Commercial Cooling", "50 W San Carlos St, San Jose, CA 95110", 37.3293, -121.8892, 41.0, "true-mfg"],
].map(([name, address, lat, lng, miles, source]) => {
  const base = source === "true-mfg" ? TRUE_ROW : CFESA_ROW;
  return {
    ...base,
    id: `${source}:${String(name).toLowerCase()}`,
    name: String(name),
    address: String(address),
    lat: Number(lat),
    lng: Number(lng),
    miles: Number(miles),
  };
});
const BAY_UNMAPPED: LocatorListing = { ...CFESA_ROW, id: "cfesa:no coordinates", name: "Daly City Hood Service", address: null, miles: 5.5 };

function output(patch: Partial<LocatorOutput>): LocatorOutput {
  return {
    brand: "True",
    origin: { label: "94122", zip: "94122" },
    radiusMiles: 50,
    results: [TRUE_ROW, CFESA_ROW],
    sources: [
      { id: "true-mfg", name: "True service locator", status: "ok", count: 1, note: null },
      { id: "cfesa", name: "CFESA member directory", status: "ok", count: 1, note: null },
    ],
    notes: ["CFESA rows are CFESA members near this area. CFESA does not say which brands they service."],
    cached: false,
    fetchedAt: "2026-12-22T18:00:00.000Z",
    ...patch,
  };
}

function phase(out: LocatorOutput, brand = out.brand): MessagePhase {
  const fes: LocatorResult = {
    tool: "manufacturer_locator",
    input: { brand, zip: out.origin.zip },
    output: out,
  };
  return { kind: "fes_locator", fes };
}

export const LOCATOR_FIXTURES: FesFixture[] = [
  { id: "locator-streaming", label: "Locator: streaming", phase: { kind: "fes_locator", pending: true } },
  {
    id: "locator-mixed",
    label: "Locator: Listed by True plus Per CFESA",
    phase: phase(output({})),
  },
  {
    id: "locator-bay-area",
    label: "Locator: Bay Area rows with coordinates (clusters on the map)",
    phase: phase(
      output({
        origin: { label: "94122", zip: "94122", lat: 37.7593, lng: -122.4836 },
        results: [...BAY_ROWS.slice(0, 2), BAY_UNMAPPED, ...BAY_ROWS.slice(2)],
        sources: [
          { id: "true-mfg", name: "True service locator", status: "ok", count: 4, note: null },
          { id: "cfesa", name: "CFESA member directory", status: "ok", count: 4, note: null },
        ],
      }),
    ),
  },
  {
    id: "locator-off",
    label: "Locator: brand locator off pending a terms check",
    phase: phase(
      output({
        brand: "Hobart",
        results: [CFESA_ROW],
        sources: [
          { id: "cfesa", name: "CFESA member directory", status: "ok", count: 1, note: null },
          {
            id: "hobart",
            name: "Hobart Find Service",
            status: "disabled",
            count: 0,
            note: "Off pending a terms check (terms unclear).",
          },
        ],
        notes: ["Hobart's own locator is off pending a terms check."],
      }),
    ),
  },
  {
    id: "locator-maker-unreachable",
    label: "Locator: the maker's own locator could not be reached",
    phase: phase(
      output({
        brand: "Pitco",
        results: [CFESA_ROW],
        sources: [
          { id: "cfesa", name: "CFESA member directory", status: "ok", count: 1, note: null },
          {
            id: "pitco",
            name: "Pitco ASAP service locator",
            url: "https://southbendnc.bullseyelocations.com/local/PitcoServiceLocator",
            status: "error",
            count: 0,
            note: "could not be reached",
          },
        ],
        notes: [
          "Pitco's own locator could not be reached, so the companies it lists are not shown here. To find them, check Pitco's website or call Pitco.",
          "CFESA rows are CFESA members near this area. CFESA does not say which brands they service.",
        ],
      }),
    ),
  },
  {
    id: "locator-empty",
    label: "Locator: nothing found, one source failed",
    phase: phase(
      output({
        results: [],
        sources: [
          { id: "true-mfg", name: "True service locator", status: "error", count: 0, note: "could not be reached" },
          { id: "cfesa", name: "CFESA member directory", status: "ok", count: 0, note: null },
        ],
        notes: [
          "True's own locator could not be reached, so the companies it lists are not shown here. To find them, check True's website or call True.",
          "CFESA rows are CFESA members near this area. CFESA does not say which brands they service.",
        ],
      }),
    ),
  },
  {
    id: "locator-all-failed",
    label: "Locator: every source failed",
    phase: phase(
      output({
        results: [],
        sources: [
          { id: "true-mfg", name: "True service locator", status: "error", count: 0, note: "could not be reached" },
          { id: "cfesa", name: "CFESA member directory", status: "error", count: 0, note: "could not be reached" },
        ],
        notes: [
          "True's own locator could not be reached, so the companies it lists are not shown here. To find them, check True's website or call True.",
          "CFESA member directory could not be reached, so its members are not shown here. Try again later, or look on cfesa.com.",
        ],
      }),
    ),
  },
  {
    id: "locator-error",
    label: "Locator: error",
    phase: { kind: "fes_locator", error: "Give a ZIP or a city and state to search near." },
  },
];
