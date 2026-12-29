import { describe, expect, test } from "bun:test";

import { type AppDoubt, partialListLine } from "../../convex/inference/appAnswers/partialReply";

/* A reply about part of a list says that it is, whether or not the model
   thought of it. */

const partial: AppDoubt = { app: "Work Orders", about: { index: 0, sent: 100, completeness: { state: "partial", total: 320 } } };
const unknown: AppDoubt = { app: "Work Orders", about: { index: 0, sent: 100, completeness: { state: "partial" } } };
const maybe: AppDoubt = { app: "Work Orders", about: { index: 0, sent: 100, completeness: { state: "maybe" } } };

describe("a reply that doesn't say so gets a line that does", () => {
  test.each([
    "You have 34 open orders, worth $1,240.50 in all.",
    "There are no open orders.",
    "34 of the 100 orders are open.",
    "Three partial shipments are late, and 12 orders are not complete.",
    "There are more boilers than coolers. The remaining budget is $300.",
    "Tienes 34 pedidos abiertos.",
    "This is not the full price. There are 34 boilers.",
    "It may have more issues next quarter. You have 34 open orders.",
    "These aren't all of them boilers, but 34 are open.",
    "There might be more delays. 34 are open.",
    "This isn't everything we hoped. 34 are open.",
    "There may well be more. The vendor only sent some of the parts, and 34 are open.",
    "That isn’t the complete repair. The boiler is part of the list of 34.",
    "Of the 320 orders, 34 are open. The first 100 of 3200 parts are here.",
  ])("%s", (reply) => {
    expect(partialListLine(reply, [partial])).toBe(
      "\n\nThis is only part of the list: Work Orders has 320 rows and sent 100.",
    );
  });
});

describe("a reply that says so stays as it is", () => {
  test.each([
    "Of the 100 orders it sent, 34 are open. That's only part of the list.",
    "34 are open, but this isn’t the full list.",
    "I looked at 100 of 320 orders, and 34 are open.",
    "This covers just one page of its records: 34 are open.",
    "This is a partial count: 34.",
    "The total is incomplete: $1,240.50 so far.",
  ])("%s", (reply) => {
    expect(partialListLine(reply, [partial])).toBe("");
  });
});

test("without a total from the app, the line says how much it sent", () => {
  expect(partialListLine("34 are open.", [unknown])).toBe(
    "\n\nThis is only part of the list: Work Orders sent 100 rows, and that isn't all it has.",
  );
});

test("a list that only may be partial matters next to a number", () => {
  expect(partialListLine("34 are open.", [maybe])).toBe(
    "\n\nThere may be more than this: Work Orders sent exactly 100 rows and doesn't say whether that's all.",
  );
  expect(partialListLine("Your boiler is fine.", [maybe])).toBe("");
});

test("each app is named once, and its name is only words", () => {
  const odd: AppDoubt = { app: "[Orders](https://x.example)", about: "broken" };
  expect(partialListLine("3 are open.", [partial, partial, odd])).toBe(
    "\n\nThis is only part of the list: Work Orders has 320 rows and sent 100. " +
      "Orders https x.example's answer broke off, so part of it may be missing.",
  );
});

test("one mention isn't enough for two lists", () => {
  const other: AppDoubt = { ...unknown, app: "Invoices" };
  expect(partialListLine("This is only part of the list: 34 are open.", [partial, other])).toContain("Invoices sent 100 rows");
});

test("nothing is added to a whole list, or to no reply", () => {
  expect(partialListLine("You have 34 open orders.", [])).toBe("");
  expect(partialListLine("", [partial])).toBe("");
});
