import type { Product, Store } from "@whirl/backend/convex/procurement/catalog";
import type { StoreAnswer, StoreSearchResult } from "@whirl/backend/convex/storeSearch/types";

import type { MessagePhase } from "@/lib/messages";

/* Every state of the store search card, with made-up products. Shown on
   /debug/fes and rendered by store-search-card.test.tsx. */

const PAGE: Record<Store, (n: number) => string> = {
  homedepot: (n) => `https://www.homedepot.com/p/Sample-Part/30000000${n}`,
  lowes: (n) => `https://www.lowes.com/pd/Sample-Part/100000000${n}`,
  amazon: (n) => `https://www.amazon.com/dp/B00SAMPLE${n}`,
};

function answer(store: Store, products: [title: string, priceCents: number | null][]): StoreAnswer {
  return {
    store,
    status: "ok",
    products: products.map(([title, priceCents], i): Product => ({ title, url: PAGE[store](i), priceCents })),
  };
}

const HOME_DEPOT = answer("homedepot", [
  ["Sample Fryer Thermostat, 200 to 400 Degrees F, 48 in. Capillary", 8420],
  ["Sample Hi-Limit Thermostat for Gas Fryers", 6199],
  ["Sample Universal Fryer Thermostat Kit", 4575],
]);
const LOWES = answer("lowes", [
  ["Sample Commercial Fryer Thermostat", 9100],
  ["Sample Oven and Fryer Thermostat with Knob", null],
]);
const AMAZON = answer("amazon", [
  [
    "Sample Parts 1234567-A8 Fryer Thermostat Replacement Compatible with Sample Commercial Gas Fryers LG300 LG400 Series, 3/8 x 3-1/4 Bulb, 54 Inch Capillary, OEM Quality",
    3899,
  ],
  ["Sample Fryer Thermostat, 1 Pack", 2750],
  ["Sample Thermostat Knob for Fryers", 1295],
]);

export const FRYER_TERM = "Vulcan fryer thermostat";

export function storeSearchPhase(
  output: StoreSearchResult["output"],
  { term = FRYER_TERM, quantity = 1 }: Partial<StoreSearchResult["input"]> = {},
): MessagePhase {
  return { kind: "fes_products", fes: { tool: "search_stores", input: { term, quantity }, output } };
}
const searched = (...stores: StoreAnswer[]) =>
  storeSearchPhase({ status: "searched", stores, searchedAt: "2026-12-27T08:00:00.000Z" });

export const STORE_SEARCH_FIXTURES: { id: string; label: string; phase: MessagePhase }[] = [
  { id: "stores-searching", label: "Stores: searching", phase: { kind: "fes_products", pending: true } },
  { id: "stores-ended", label: "Stores: the reply ended before they answered", phase: searched() },
  { id: "stores-results", label: "Stores: products from all three", phase: searched(HOME_DEPOT, LOWES, AMAZON) },
  {
    id: "stores-one-failed",
    label: "Stores: one didn't answer",
    phase: searched(HOME_DEPOT, { store: "lowes", status: "failed" }, answer("amazon", [])),
  },
  {
    id: "stores-no-match",
    label: "Stores: no matches",
    phase: searched(answer("homedepot", []), answer("lowes", []), answer("amazon", [])),
  },
  {
    id: "stores-no-answer",
    label: "Stores: none answered",
    phase: searched(
      { store: "homedepot", status: "failed" },
      { store: "lowes", status: "failed" },
      { store: "amazon", status: "failed" },
    ),
  },
  {
    id: "stores-waiting",
    label: "Stores: waiting for the person",
    phase: storeSearchPhase(
      { status: "waiting", notTyped: ["Frymaster", "8262"] },
      { term: "Frymaster 8262 thermostat", quantity: 2 },
    ),
  },
  {
    id: "stores-limit",
    label: "Stores: too many searches",
    phase: { kind: "fes_products", error: "Too many searches. Please wait a minute." },
  },
];
