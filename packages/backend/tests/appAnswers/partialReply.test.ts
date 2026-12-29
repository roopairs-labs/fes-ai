import { describe, expect, test } from "bun:test";

import { type AppDoubt, partialListLine } from "../../convex/inference/appAnswers/partialReply";
import { connect, orders } from "./fakeApp";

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

describe("a reply about a complete list never gets a line", () => {
  const { rows } = orders(1203);
  test.each<[string, object]>([
    ["a short list", rows.slice(0, 3)],
    ["a list of no usual size", { orders: rows.slice(0, 87) }],
    ["a long list", { orders: rows }],
    ["no rows", { orders: [] }],
    ["a round number, and no more", { orders: rows.slice(0, 100), has_more: false }],
    ["a round number, and no next page", { orders: rows.slice(0, 100), next_cursor: null }],
    ["a round number that is the total", { orders: rows.slice(0, 100), total_count: 100 }],
    ["no list", { id: "wo-1", status: "Open" }],
  ])("%s", async (_name, answer) => {
    const app = connect([answer]);
    await app.call();
    await app.read({ work: "count" });
    for (const reply of ["You have 34 open orders.", "That's everything.", "Forty are open.", "All of them are open, and none are late."]) {
      expect(app.lineUnder(reply)).toBe("");
    }
  });

  test("but one that stops at a round number, with no word from the app, may not be complete", async () => {
    const app = connect([{ orders: rows.slice(0, 100) }]);
    await app.call();
    expect(app.lineUnder("That's everything.")).toContain("There may be more than this");
    expect(app.lineUnder("The cooler is fine.")).toBe("");
  });
});

test("answers that apps shortened get one sentence, and none for an app whose list has a line", () => {
  const files: AppDoubt = { app: "Acme Files", about: "shortened" };
  const jobs: AppDoubt = { app: "Acme Jobs", about: "shortened" };
  const orders: AppDoubt = { app: "Work Orders", about: "shortened" };
  expect(partialListLine("Done.", [files, jobs, files])).toBe("\n\nAcme Files and Acme Jobs shortened their answers, so parts of them may be missing.");
  expect(partialListLine("Done.", [orders, partial, files])).toBe(
    "\n\nThis is only part of the list: Work Orders has 320 rows and sent 100. Acme Files shortened this answer, so parts of it may be missing.",
  );
});
