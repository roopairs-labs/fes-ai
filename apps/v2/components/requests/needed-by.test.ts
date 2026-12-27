// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { neededBy } from "./needed-by";

/** Local time on a day in December 2026. The 20th and the 27th are Sundays. */
const dec = (day: number, hour = 9) => new Date(2026, 11, day, hour).getTime();

test("a request needed today names its day once that day is over", () => {
  expect(neededBy("today", dec(24), dec(24, 23))).toBe("Needed today");
  expect(neededBy("today", dec(24, 23), dec(25, 0))).toBe("Needed Dec 24");
});

test("a request needed this week names its week once that week is over", () => {
  expect(neededBy("this_week", dec(23), dec(26, 23))).toBe("Needed this week");
  expect(neededBy("this_week", dec(23), dec(27, 0))).toBe("Needed the week of Dec 20");
  const nextYear = new Date(2027, 0, 2).getTime();
  expect(neededBy("this_week", dec(27), nextYear)).toBe("Needed this week");
});

test("an emergency and a flexible request read the same on any day", () => {
  for (const now of [dec(24), dec(31)]) {
    expect(neededBy("emergency", dec(24), now)).toBe("Emergency");
    expect(neededBy("flexible", dec(24), now)).toBe("Flexible timing");
  }
});
