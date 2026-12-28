// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { normalizeMathDelimiters } from "./normalize-math";

test("prices in a document stay prices", () => {
  for (const text of [
    "Parts are $5 and labor is $10.",
    "The visit costs 2 x $45=$90.",
    "Total: $1,200 (=$1,000 + $200)",
    "Labor ($/hr) = 95, overtime ($/hr) = 140",
    "Unit cost ($) = 45, total ($) = 90",
    "| $84.50 | [Buy](https://parts.test/item?id=12)<br>$12 shipping |",
    "| 2 x $45<br>= US$90 |",
    "| Fee_1 ($) | Fee_2 ($) |",
  ]) {
    expect(normalizeMathDelimiters(text)).toBe(text);
  }
});

test("a formula between single dollar signs is still a formula", () => {
  for (const formula of ["x^2 = 4", "3 + 5 = 8", "12 * 9", "\\frac{1}{2}", "Q = m c_p (T_1 - T_2)", "-4 = x"]) {
    expect(normalizeMathDelimiters(`So $${formula}$ holds.`)).toBe(`So $$${formula}$$ holds.`);
  }
  expect(normalizeMathDelimiters("| $x^2$ | $y = 5$<br>$z = 6$ |")).toBe("| $$x^2$$ | $$y = 5$$<br>$$z = 6$$ |");
});

test("words in brackets that were saved with backslashes stay words", () => {
  for (const text of ["Clean it \\[see note 2\\] first.", "- \\[ \\] Fan\n- \\[x\\] Belt", "\\[note\\_2\\]", "\\[and/or\\]"]) {
    expect(normalizeMathDelimiters(text)).toBe(text);
  }
});

test("a formula in LaTeX's own brackets is still a formula", () => {
  for (const formula of [" x^2 = 4 ", "\nQ = m c_p \\Delta T\n", "\\frac{1}{2}", "a + b", "x \\\\[4pt] y = 2 \\\\"]) {
    expect(normalizeMathDelimiters(`So \\[${formula}\\] holds.`)).toBe(`So $$${formula}$$ holds.`);
    expect(normalizeMathDelimiters(`So \\(${formula}\\) holds.`)).toBe(`So $$${formula}$$ holds.`);
  }
});

test("blanks after a dollar sign, a dollar sign with a backslash and link addresses stay as they are", () => {
  for (const text of [
    "US$____, CA$____",
    "US$\\_\\_\\_\\_ = CA$\\_\\_\\_\\_",
    "Set \\$HOME=/tmp and \\$PATH",
    "[Valve](https://en.wiki.test/Valve_\\(mechanics\\)) and [pump](https://web.test/?a=$x&b=$y)",
  ]) {
    expect(normalizeMathDelimiters(text)).toBe(text);
  }
  expect(normalizeMathDelimiters("\\(f[x](y)\\) and [pump](https://web.test/a), $x^2$")).toBe(
    "$$f[x](y)$$ and [pump](https://web.test/a), $$x^2$$",
  );
});
