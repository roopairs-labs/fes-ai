// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Streamdown } from "streamdown";
import { createPlainDashes } from "@whirl/backend/convex/inference/plainDashes";

/* Every reply has its em dashes swapped for hyphens before it is shown. That
   may change the words, never the page: no new bullet or heading, no broken
   link, no lost bold. */

const REPLIES: Record<string, string> = {
  "a line that starts with a dash": "Call Acme\n\u2014 they are 4 miles away",
  "a dash alone under a paragraph": "Call Acme first\n\u2014\nThen Bravo",
  "a row of dashes under a paragraph": "Call Acme first\n\u2014\u2014\u2014\nThen Bravo",
  "a quote with a name": "> They came the same day.\n> \u2014 A customer",
  "bold and italics around a dash": "**Step 1\u2014** check *Acme\u2014* and ***this\u2014*** then *\u2014 rest*",
  "a list": "* Acme\u2014*closest*\n* **Bravo**\u2014open late\n* \u2014 no answer",
  "a link with a dash in its address": "[Parts list](https://acme.test/parts\u2014list)\u2014start here",
  "a table with empty cells": "| Name | Phone |\n|---|---|\n| Acme | \u2014 |\n| \u2014 | 555 |",
  "a line that starts with a dash inside a details block": "<details>\n<summary>Who</summary>\n\u2014 Acme is close\n</details>",
  "code inside another block": "```markdown\n```js\na \u2014 b\n```\n\nDone\u2014save it.",
};

const render = (source: string) =>
  renderToStaticMarkup(
    <Streamdown mode="static" linkSafety={{ enabled: false }}>
      {source}
    </Streamdown>,
  );
const withoutText = (html: string) => html.replace(/>[^<]+</g, "><");

for (const [name, written] of Object.entries(REPLIES)) {
  test(`${name} renders the same after the swap`, () => {
    const shown = createPlainDashes()(written);
    expect(shown).not.toBe(written);
    expect(withoutText(render(shown))).toBe(withoutText(render(written)));
    expect(render(shown)).not.toContain("\\");
  });
}
