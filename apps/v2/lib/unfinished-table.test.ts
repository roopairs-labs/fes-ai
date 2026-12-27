// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";

import { withoutUnfinishedTable } from "./unfinished-table";

const TABLE = "| Check | How often |\n|:--|---|\n";
const everyPrefix = (text: string) => Array.from({ length: text.length + 1 }, (_, end) => text.slice(0, end));

test("a table being written never shows as loose text", () => {
  const intro = "Here is a schedule:\n\n";
  for (const written of everyPrefix(`${intro}${TABLE}| Door gasket | Weekly |\n`)) {
    const shown = withoutUnfinishedTable(written);
    if (shown.includes("|")) expect(shown).toStartWith(intro + TABLE.trimEnd());
    else expect(intro).toStartWith(shown);
  }
});

test("a reply that opens with a table shows nothing until it is one", () => {
  expect(withoutUnfinishedTable("| Check | How often |\n|:--|")).toBe("");
  expect(withoutUnfinishedTable(TABLE)).toBe(TABLE);
});

test("the rows after that show as they are written", () => {
  for (const row of everyPrefix("| Door gasket | Weekly |\n| Condenser coil |")) {
    expect(withoutUnfinishedTable(TABLE + row)).toBe(TABLE + row);
  }
});

test.each([
  "Turn the unit off. Then wait.",
  "- Check the door gasket\n- Clean",
  "| not a table\n\nMore text",
  "| not a table\n| either",
  "| not a table\nMore text",
  "",
])("%j is left alone", (text: string) => {
  expect(withoutUnfinishedTable(text)).toBe(text);
});
