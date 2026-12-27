// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { KatexFormula } from "./katex-formula";

const draw = (tex: string) => renderToStaticMarkup(<KatexFormula tex={tex} />);

test("a formula draws math, and no link, picture or style of its own", () => {
  expect(draw("x^2")).toContain("katex");
  for (const command of [
    "\\href{https://shop.example.com}{x}",
    "\\url{https://shop.example.com}",
    "\\includegraphics{https://shop.example.com/p.png}",
    "\\htmlStyle{position:fixed}{x}",
    "\\htmlClass{fixed}{x}",
    "\\htmlId{composer}{x}",
    "\\htmlData{open=1}{x}",
  ]) {
    expect(draw(command)).not.toMatch(/<a |<img|position:fixed|class="[^"]*\bfixed\b|id="composer"|data-open/);
  }
});
