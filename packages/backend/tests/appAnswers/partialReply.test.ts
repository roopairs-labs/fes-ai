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
    "I found 34. There may be more, because Work Orders only sent the first 100.",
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

test("nothing is added to a whole list, or to no reply", () => {
  expect(partialListLine("You have 34 open orders.", [])).toBe("");
  expect(partialListLine("", [partial])).toBe("");
});
