// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";

import { monthlyPlanPrice } from "./plan-price";

test("reads the flat monthly price from the catalog, not the usage allowance", () => {
  expect(monthlyPlanPrice({
    items: [
      { type: "price", interval: "month", price: 17.25 },
      { type: "feature", interval: "week" },
    ],
  })).toBe(17.25);
});

test("does not advertise a guessed price for a missing or different billing model", () => {
  expect(monthlyPlanPrice(undefined)).toBeUndefined();
  expect(monthlyPlanPrice({ items: [{ type: "price", interval: "year", price: 10 }] })).toBeUndefined();
  expect(monthlyPlanPrice({
    items: [
      { type: "price", interval: "month", price: 10 },
      { type: "priced_feature", interval: "month", price: 1 },
    ],
  })).toBeUndefined();
});
