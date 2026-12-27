// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { INTEGRATIONS } from "@whirl/backend/convex/integrationRegistry/entries";

const LOGOS = join(import.meta.dirname, "../public/logos");
const SOURCES = join(import.meta.dirname, "../../../docs/fes/integration-logos.md");

const files = readdirSync(LOGOS).sort();

test("every app has its own logo, and every logo belongs to an app", () => {
  expect(INTEGRATIONS.map(({ logo }) => logo.file).sort()).toEqual(files);
});

test("every logo has its source written down", () => {
  const sources = readFileSync(SOURCES, "utf8");
  expect(files.filter((file) => !sources.includes(`| \`${file}\` |`))).toEqual([]);
});

/* We serve them from our own address, where a script in one would run as ours. */
test("an SVG logo is only a drawing", () => {
  const active = /<script|<foreignObject|\son\w+\s*=|javascript:|href\s*=\s*["'](?!#)|url\((?!["']?#)|@import/i;
  const svgs = files.filter((file) => file.endsWith(".svg"));
  expect(svgs.filter((file) => active.test(readFileSync(join(LOGOS, file), "utf8")))).toEqual([]);
});
