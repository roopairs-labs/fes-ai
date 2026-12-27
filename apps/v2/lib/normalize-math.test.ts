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
    "US$____, CA$____",
    "US$\\_\\_\\_\\_ = CA$\\_\\_\\_\\_",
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

test("a price range stays a price range", () => {
  for (const range of ["$$ to $$$", "$$-$$$", "$$, or $$$", "$$$ and $$$$"]) {
    const saved = range.replace(/\$/g, "\\$&");
    expect(normalizeMathDelimiters(`Price: ${range} each, $x^2$`)).toBe(`Price: ${saved} each, $$x^2$$`);
  }
  for (const text of ["$$x - y$$", "$$\nab\n$$", "$$t_o$$"]) expect(normalizeMathDelimiters(text)).toBe(text);
});

test("square brackets a document saved with backslashes are words", () => {
  for (const text of [
    "\\[Customer name\\] agrees to pay \\[Company name\\].",
    "Start date: \\[TBD\\]",
    "- \\[ \\] Gasket checked\n- \\[x\\] Fan checked",
    "\\[Site 4, by the door\\]",
    "\\[unit_serial_number\\]",
    "\\[set `FAN=1` first\\]",
    "From \\[0, 5) at x = 2.\n\nFrom (0, 5\\] at y = 3.",
  ]) {
    expect(normalizeMathDelimiters(text)).toBe(text);
  }
});

test("a formula written with backslashes and brackets is still a formula", () => {
  for (const formula of ["Q = m c \\Delta T", "\\frac{1}{2}", "x^2", "T_1", "a < b", "\nV / R\n"]) {
    expect(normalizeMathDelimiters(`So \\[${formula}\\] holds.`)).toBe(`So $$${formula}$$ holds.`);
    expect(normalizeMathDelimiters(`So \\(${formula}\\) holds.`)).toBe(`So $$${formula}$$ holds.`);
  }
  expect(normalizeMathDelimiters("With \\(x\\) in \\[Site\\], \\[y = 2\\]")).toBe("With $$x$$ in \\[Site\\], $$y = 2$$");
});

test("backslashes someone typed, code and link addresses stay as they are", () => {
  for (const text of [
    "C:\\\\(1\\\\)\\\\[x=2\\\\]",
    "Set \\$HOME=/tmp and \\$PATH",
    "`\\(x\\)` and `$x^2$`",
    "[Valve](https://en.wiki.test/Valve_\\(mechanics\\)) and [pump](https://web.test/?a=$x&b=$y)",
  ]) {
    expect(normalizeMathDelimiters(text)).toBe(text);
  }
});

test("a formula next to another keeps to itself, whatever is in it", () => {
  for (const text of [
    "Two visits are $$\\$45 \\times 2 = \\$90$$ and $$\\$50 \\times 3$$.",
    "$$f[x](y)$$, $$g$$",
    "$$\\text{if $x$ is 5}$$ or $$y$$",
    "$$\\text{see \\(x\\)}$$ - $$y$$",
    "2 x $45=$90, and $$P = V I$$",
    "Rated $$ $$x^2$$ here",
    "$$\nP = V I\n$$\n\nand $$x$$",
  ]) {
    expect(normalizeMathDelimiters(text)).toBe(text);
  }
  expect(normalizeMathDelimiters("\\(f[x](y)\\) and \\([a, b](t)\\)")).toBe("$$f[x](y)$$ and $$[a, b](t)$$");
});

test("two dollar signs with no partner in the paragraph start nothing", () => {
  const text = "The place is $$, says \\(x\\).\n\nSo is $$ here, with $y = 2$.";
  expect(normalizeMathDelimiters(text)).toBe("The place is $$, says $$x$$.\n\nSo is $$ here, with $$y = 2$$.");
});
