// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { DARK_DIAGRAM_BACKGROUND, svgForNewTab } from "./mermaid-open";
import { sanitizeMermaidSvg } from "./mermaid-safety";
import fixtures from "./mermaid-svg-fixtures.json";

/* "Open diagram in a new tab" from a dark chat showed dark-theme boxes on a
   white page (Zinc's live check of 51019df). */

describe("svgForNewTab", () => {
  test("a dark diagram gets the dark background on its root, before its own style", () => {
    expect(svgForNewTab('<svg id="d" style="max-width: 10px;"><g></g></svg>', true)).toBe(
      `<svg id="d" style="background:${DARK_DIAGRAM_BACKGROUND};max-width: 10px;"><g></g></svg>`,
    );
    expect(svgForNewTab('<svg id="d"><g style="fill:red"></g></svg>', true)).toBe(
      `<svg id="d" style="background:${DARK_DIAGRAM_BACKGROUND}"><g style="fill:red"></g></svg>`,
    );
  });

  test("a light diagram is unchanged", () => {
    const svg = '<svg id="d" style="max-width: 10px;"><g></g></svg>';
    expect(svgForNewTab(svg, false)).toBe(svg);
  });

  test("real scrubbed Mermaid output: only the root changes", () => {
    const clean = sanitizeMermaidSvg(fixtures.flowchart, ["https://ai.fes.directory"]);
    const dark = svgForNewTab(clean, true);
    expect(dark.match(/^<svg\b[^>]*>/)?.[0]).toContain(`style="background:${DARK_DIAGRAM_BACKGROUND};max-width:`);
    expect(dark.replace(`background:${DARK_DIAGRAM_BACKGROUND};`, "")).toBe(clean);
  });

  test("a diagram in its own tab has no links", () => {
    const clean = sanitizeMermaidSvg(
      '<svg id="d"><a xlink:href="https://shop.example.com/?a=1&amp;b=2" class="box"><text>Shop</text></a><a href="https://shop.example.com/b"><animate attributeName="x" to="1"/></a><use href="#arrow"/></svg>',
      ["https://ai.fes.directory"],
    );
    expect(clean).toContain("shop.example.com");
    for (const dark of [false, true]) {
      const svg = svgForNewTab(clean, dark);
      expect(svg).not.toContain("shop.example.com");
      expect(svg).toContain('<a class="box"><text>Shop</text></a>');
      expect(svg).toContain('<use href="#arrow"/>');
    }
  });

  test("the background is a plain color", () => {
    expect(DARK_DIAGRAM_BACKGROUND).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
