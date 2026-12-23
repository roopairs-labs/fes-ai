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
    id: "locator-empty",
    label: "Locator: nothing found, one source failed",
    phase: phase(
      output({
        results: [],
        sources: [
          { id: "true-mfg", name: "True service locator", status: "error", count: 0, note: "could not be reached" },
          { id: "cfesa", name: "CFESA member directory", status: "ok", count: 0, note: null },
        ],
        notes: ["True service locator could not be reached. Try again later."],
      }),
    ),
  },
  {
    id: "locator-error",
    label: "Locator: error",
    phase: { kind: "fes_locator", error: "Give a ZIP or a city and state to search near." },
  },
];
