import { describe, expect, test } from "bun:test";

import { type AppDoubt, partialListLine } from "../../convex/inference/appAnswers/partialReply";

/* A reply about part of a list says that it is, whether or not the model
   thought of it, in words that come from what the app sent. */

const partial: AppDoubt = { app: "Work Orders", about: { index: 0, sent: 100, completeness: { state: "partial", total: 320 } } };
const unknown: AppDoubt = { app: "Work Orders", about: { index: 0, sent: 100, completeness: { state: "partial" } } };
const maybe: AppDoubt = { app: "Work Orders", about: { index: 0, sent: 100, completeness: { state: "maybe" } } };

describe("a reply about part of a list always gets a line that says so, whatever it says itself", () => {
  test.each([
    "You have 34 open orders, worth $1,240.50 in all.",
    "There are no open orders.",
    "Your boiler is fine.",
    "Tienes treinta y cuatro pedidos abiertos.",
    "This is not the full price. There are 34 boilers.",
    "There might be more delays. 34 are open.",
    "This is only part of the list: 34 of the 100 orders it sent are open.",
  ])("%s", (reply) => {
    expect(partialListLine(reply, [partial])).toBe(
      "\n\nThis is only part of the list: Work Orders has 320 rows and sent 100.",
    );
  });
});

test("without a total from the app, the line says how much it sent", () => {
  expect(partialListLine("34 are open.", [unknown])).toBe(
    "\n\nThis is only part of the list: Work Orders sent 100 rows, and that isn't all it has.",
  );
});

test("a list that only may be partial matters when something is counted", () => {
  expect(partialListLine("34 are open.", [maybe])).toBe(
    "\n\nThere may be more than this: Work Orders sent exactly 100 rows and doesn't say whether that's all.",
  );
  for (const reply of ["None of them are open.", "That's everything.", "Forty are open.", "A few are open.", "٣٤"]) {
    expect(partialListLine(reply, [maybe])).toContain("There may be more than this");
  }
  expect(partialListLine("Your boiler is fine.", [maybe])).toBe("");
});

test("each app is named once, and its name is only words", () => {
  const odd: AppDoubt = { app: "[Orders](https://x.example)", about: "broken" };
  expect(partialListLine("3 are open.", [partial, partial, odd])).toBe(
    "\n\nThis is only part of the list: Work Orders has 320 rows and sent 100. " +
      "Orders https x.example's answer broke off, so part of it may be missing.",
  );
});

test("two partial lists are both named", () => {
  const other: AppDoubt = { ...unknown, app: "Invoices" };
  const added = partialListLine("34 are open.", [partial, other]);
  expect(added).toContain("Work Orders has 320 rows and sent 100.");
  expect(added).toContain("Invoices sent 100 rows");
});

test("nothing is added to a whole list, or to no reply", () => {
  expect(partialListLine("You have 34 open orders.", [])).toBe("");
  expect(partialListLine("", [partial])).toBe("");
});
