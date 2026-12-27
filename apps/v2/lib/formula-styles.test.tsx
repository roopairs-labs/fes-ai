// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { createMathPlugin } from "@streamdown/math";
import katex from "katex";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { Streamdown } from "streamdown";

/* Pages load the stylesheet of the `katex` this app installs, but chat draws
   its formulas with the one @streamdown/math brings. KaTeX 0.18 renamed its
   classes, so when the two drift apart, chat formulas draw on top of
   themselves. */

const FORMULA = "\\frac{m \\cdot L_f}{\\sqrt{t}}";

function classNames(html: string): string[] {
  const names = [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/));
  return [...new Set(names)].filter(Boolean);
}

test("chat draws formulas for the stylesheet the page loads", () => {
  const chat = renderToStaticMarkup(
    <Streamdown mode="static" plugins={{ math: createMathPlugin() }}>
      {`$$\n${FORMULA}\n$$`}
    </Streamdown>,
  );

  const styled = classNames(katex.renderToString(FORMULA, { displayMode: true }));
  const drawn = classNames(chat);
  expect(styled.filter((name) => !drawn.includes(name))).toEqual([]);
});

test("downloads link the stylesheet of the KaTeX that drew them", () => {
  const source = readFileSync(new URL("./document-export.ts", import.meta.url), "utf8");

  expect(source.match(/katex@([\d.]+)\/dist\/katex\.min\.css/)?.[1]).toBe(katex.version);
});
