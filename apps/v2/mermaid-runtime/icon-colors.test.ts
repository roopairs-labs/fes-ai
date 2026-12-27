// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { MERMAID_SANITIZE } from "../lib/mermaid-safety";
import { iconColorsAsAttributes } from "./icon-colors";

const mermaid = readFileSync(createRequire(import.meta.url).resolve("mermaid/dist/mermaid.min.js"), "utf8");

/** The shapes of Mermaid's built-in icons, as its bundle spells them: the
 *  80x80 backgrounds and what is drawn on them. */
function iconShapes(bundle: string): string[] {
  const bodies = bundle.match(/<g><rect width="80" height="80"[^'`]*|\{body:\w+\('[^']*'\)\}/g) ?? [];
  return bodies.flatMap((body) => body.match(/<(?:rect|path|line|ellipse|circle|text) [^>]*>/g) ?? []);
}

/** What the label sanitizer leaves of a tag. */
function sanitized(tag: string): string {
  return MERMAID_SANITIZE.FORBID_ATTR.reduce((rest, name) => rest.replace(new RegExp(` ${name}="[^"]*"`, "g"), ""), tag);
}

describe("Mermaid's built-in icons", () => {
  test("every shape keeps its color through the label sanitizer", () => {
    const shapes = iconShapes(iconColorsAsAttributes(mermaid));
    expect(shapes.length).toBeGreaterThan(40);
    // SVG fills a shape that names no fill with black.
    expect(shapes.map(sanitized).filter((shape) => !/ fill="[^"]+"/.test(shape))).toEqual([]);
  });

  test("a style becomes the attributes that mean the same", () => {
    expect(iconColorsAsAttributes('<line x1="1" style="fill: none; stroke: #fff; stroke-width: 2px;"/>')).toBe(
      '<line x1="1" fill="none" stroke="#fff" stroke-width="2px"/>',
    );
  });

  test("a style that isn't only icon colors is left alone", () => {
    const other = '<div style="display: flex; white-space: nowrap;">';
    expect(iconColorsAsAttributes(other)).toBe(other);
  });
});
