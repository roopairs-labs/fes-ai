import { describe, expect, test } from "bun:test";

import { addAmounts, formatAmount, readAmount, ZERO } from "../../convex/inference/appAnswers/amounts";
import { connect } from "./fakeApp";

const written = (value: unknown) => {
  const read = readAmount(value);
  return read && [formatAmount(read.amount), read.currency];
};

describe("an amount", () => {
  test.each([
    [19.99, "19.99", undefined],
    [-0.5, "-0.5", undefined],
    ["1,234.50", "1234.50", undefined],
    ["$1,234.50", "1234.50", "$"],
    ["-$5.25", "-5.25", "$"],
    ["$-5.25", "-5.25", "$"],
    ["(5.25)", "-5.25", undefined],
    ["\u22125.25", "-5.25", undefined],
    ["12.00 EUR", "12.00", "EUR"],
    ["CA$ 3", "3", "CA$"],
    [1e-7, "0.0000001", undefined],
    ["007", "7", undefined],
  ])("%p is %p %p", (value, amount, currency) => {
    expect(written(value)).toEqual([amount, currency]);
  });

  test.each([
    ["12,50"], ["1.234,56"], ["12 PCS"], ["n/a"], [""], ["1-2"], ["--5"], ["-(5)"], ["$5 EUR"], ["2026-01-31"],
    [12345678901234567890], [Number.NaN], [true], [null], [["5"]], ["1e999"], ["9".repeat(100)],
  ])("%p isn't clearly one", (value) => {
    expect(readAmount(value)).toBeNull();
  });

  test("adds up to the cent, where numbers drift", () => {
    const tenths = Array.from({ length: 1000 }, () => readAmount(0.1)!.amount);
    expect(formatAmount(tenths.reduce(addAmounts, ZERO))).toBe("100.0");
    expect(formatAmount(addAmounts(readAmount(0.07)!.amount, readAmount("-0.1")!.amount))).toBe("-0.03");
  });
});

const bills = [
  { id: "b1", total: { amount: "1,000.10", currency: "USD" }, vendor: "Bay Refrigeration" },
  { id: "b2", total: { amount: "-0.20", currency: "usd" }, vendor: "Bay Refrigeration" },
  { id: "b3", total: { amount: 99.95, currency: "EUR" }, vendor: "Nordkalt" },
  { id: "b4", total: { amount: "(10.05)", currency: "EUR" }, vendor: "Nordkalt" },
];
const filler = Array.from({ length: 20 }, (_, index) => ({ id: `f${index}`, total: { amount: "0.00", currency: "USD" }, vendor: "Filler" }));

test("currencies are added up apart, never together", async () => {
  const app = connect([{ bills: [...bills, ...filler] }]);
  await app.call();
  const { data, notes } = await app.read({ work: "sum", field: "total.amount" });
  expect(data.totals).toEqual([
    { currency: "USD", sum: "999.90", rows: 22 },
    { currency: "EUR", sum: "89.90", rows: 2 },
  ]);
  expect(notes).toContain("never add them together");
  const byVendor = await app.read({ work: "sum", field: "total.amount", groupBy: "vendor" });
  expect(byVendor.data.totals).toContainEqual({ group: "Nordkalt", currency: "EUR", sum: "89.90", rows: 2 });
});

test("a value nobody can read as an amount is reported, and the total isn't called complete", async () => {
  const app = connect([{ bills: [...filler, { id: "x", total: { amount: "12,50", currency: "EUR" } }, { id: "y", total: {} }] }]);
  await app.call();
  const { data, notes } = await app.read({ work: "sum", field: "total.amount" });
  expect(data.complete).toBe(false);
  expect(notes).toContain("NOT COMPLETE. In no total, because this field isn't clearly an amount: 1 row.");
  expect(notes).toContain("1 row has nothing in this field.");
});

test("a table without field names adds up by its header row", async () => {
  const cells = Array.from({ length: 41 }, (_, index) => [`Site ${index}`, "$10.01"]);
  const app = connect([{ range: "A1:B42", values: [["Site", "Cost"], ...cells] }]);
  await app.call();
  const { data } = await app.read({ work: "sum", field: "Cost", headerRow: true });
  expect(data).toMatchObject({ complete: true, matching: 41, totals: [{ currency: "$", sum: "410.41", rows: 41 }] });
});
