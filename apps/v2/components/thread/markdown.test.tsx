// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown } from "./markdown";

/* What the text of a reply may turn into on the page. The model writes it, and
   it can repeat anything it has read. */

const SHOP = "https://shop.example.com";

/** A reply's HTML, without the spans that fade in each new letter. */
const draw = (reply: string, streaming = false) =>
  renderToStaticMarkup(<Markdown streaming={streaming}>{reply}</Markdown>).replace(
    /<span data-sd-animate[^>]*>([^<]*)<\/span>/g,
    "$1",
  );

const elements = (html: string) => new Set([...html.matchAll(/<([a-z][\w-]*)/g)].map(([, name]) => name));

describe("the text of a reply", () => {
  for (const streaming of [true, false]) {
    test(`turns every link into a button that asks first, ${streaming ? "while it is written" : "once it is done"}`, () => {
      const html = draw(
        [
          `[markdown](${SHOP}/a) <a href="${SHOP}/b" target="_self">raw</a> <${SHOP}/c> ${SHOP}/d [reference][r] note[^1]`,
          `[r]: ${SHOP}/e`,
          `[^1]: [footnote](${SHOP}/f)`,
        ].join("\n\n"),
        streaming,
      );
      expect(elements(html)).not.toContain("a");
      for (const words of ["markdown", "raw", `${SHOP}/c`, `${SHOP}/d`, "reference", "footnote"]) {
        expect(html).toMatch(new RegExp(`<button[^>]*data-streamdown="link"[^>]*>${words}</button>`));
      }
    });
  }

  test("leaves a link that runs code or opens another app as words", () => {
    const html = draw('[a](javascript:alert(1)) [b](data:text/html,hi) [c](vscode://file/etc) <a href="javascript:alert(1)">d</a>');
    expect(html).not.toContain("<button");
    expect(html.match(/\[blocked\]/g)).toHaveLength(4);
  });

  test("brings no buttons, forms, frames, scripts or styles of its own", () => {
    const html = draw(
      [
        '<button onclick="alert(1)">Approve</button> <dialog open>Sign in again</dialog>',
        `<form action="${SHOP}"><input name="q" value="hello"><input type="submit"><textarea>t</textarea></form>`,
        `<iframe src="${SHOP}"></iframe> <object data="${SHOP}"></object> <embed src="${SHOP}"> <video src="${SHOP}" autoplay></video>`,
        `<script>alert(1)</script> <style>body{display:none}</style> <link rel="stylesheet" href="${SHOP}"> <base href="${SHOP}">`,
        '<div id="composer" class="fixed inset-0" style="position:fixed;inset:0" onmouseover="alert(1)">Cover</div>',
        '<details open ontoggle="alert(1)"><summary>More</summary>Inside</details>',
      ].join("\n\n"),
    );
    const allowed = new Set(["div", "p", "span", "input", "details", "summary"]);
    expect([...elements(html)].filter((name) => !allowed.has(name!))).toEqual([]);
    // A field is only ever the box of a task list, greyed out.
    for (const [field] of html.matchAll(/<input[^>]*>/g)) expect(field).toMatch(/type="checkbox".*disabled|disabled.*type="checkbox"/);
    expect(html).not.toMatch(/ (?:on\w+|style)=|class="fixed|id="composer"/);
    expect(html).toContain("Approve");
  });

  test("shows a picture from another site as a link", () => {
    const html = draw(`![one](${SHOP}/a.png) <img src="${SHOP}/b.png" srcset="${SHOP}/c.png 2x"> <picture><source srcset="${SHOP}/d.png"></picture>`);
    expect(html).not.toMatch(/<img|srcset/i);
    expect(html.match(/>Image from shop\.example\.com</g)).toHaveLength(2);
  });
});
