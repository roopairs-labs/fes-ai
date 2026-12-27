// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { Editor, type JSONContent } from "@tiptap/react";
import { Markdown } from "tiptap-markdown";

import { normalizeMathDelimiters } from "@/lib/normalize-math";

import { DocumentTables } from "./document-table";
import { DocumentKit } from "./document-text";
import { getMarkdown } from "./editor-markdown";
import { BlockMath, InlineMath } from "./math-extension";

/* What someone types in a document is saved as Markdown, and reads back as the
   same words in the same place. */

const text = (words: string, ...marks: (string | JSONContent)[]): JSONContent => ({
  type: "text",
  text: words,
  marks: marks.map((mark) => (typeof mark === "string" ? { type: mark } : mark)) as JSONContent["marks"],
});
const link = (href: string) => ({ type: "link", attrs: { href } });
const block = (type: string, ...content: (string | JSONContent)[]): JSONContent => ({
  type,
  content: content.map((part) => (typeof part === "string" ? text(part) : part)),
});
const p = (...content: (string | JSONContent)[]) => block("paragraph", ...content);
const lineBreak = { type: "hardBreak" };

function editorWith(...content: JSONContent[]) {
  return new Editor({
    element: null,
    extensions: [
      DocumentKit,
      DocumentTables,
      InlineMath,
      BlockMath,
      Markdown.configure({ html: false, linkify: true, breaks: true }),
    ],
    content: { type: "doc", content },
  });
}

const saved = (...content: JSONContent[]) => getMarkdown(editorWith(...content)).trimEnd();

/** The HTML the editor makes of a saved document when it's opened again. */
function opened(markdown: string): string {
  const { markdown: storage, inlineMath } = editorWith(p()).storage as unknown as {
    markdown: { parser: { md: { render: (markdown: string) => string } } };
    inlineMath: { markdown: { parse: { setup: (md: unknown) => void } } };
  };
  inlineMath.markdown.parse.setup(storage.parser.md);
  return storage.parser.md.render(normalizeMathDelimiters(markdown));
}
const reopened = (...content: JSONContent[]) => opened(saved(...content));

const escapeHtml = (words: string) =>
  words.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const TYPED = [
  "[Customer name] agrees to pay [Company name].",
  "Start date: [TBD]",
  "[ ] Gasket checked",
  "[x] Gasket checked",
  "Signed: ____________________",
  "Name: ____ Date: ____",
  "2 x $45=$90",
  "Labor ($/hr) = 95, overtime ($/hr) = 140",
  "Costs $5_000 or $6_000",
  "Price range: $$-$$$",
  "Deposit: US$____, CA$____",
  "1) Turn the unit off",
  "1. Turn the unit off",
  "2026. A good year",
  "# 4 cooler",
  "- 4 F",
  "+ 4 F",
  "-",
  "---",
  "===",
  "> 40 F",
  "| 38 F",
  "```",
  "~~~",
  "~38 F~",
  "~~38 F~~",
  "*required",
  "**required**",
  "_required_",
  "a_b_c",
  "`E1`",
  "C:\\new\\(1)\\[2]",
  "<b>38 F</b>",
  "R&D &amp; &copy; &#39;",
  "[1]: see the manual",
  "[Date]: 12/27",
  "[x = 3]: the setting",
  "[Manual](page 4)",
  "![door](photo)",
  "Unit ]3[",
  "Serial #",
  "Allow https://*.example.com and https://*.example.org",
  "Ends in a backslash \\",
];

/** Where words can be typed, and the HTML around them. */
const PLACES: Record<string, [(words: string) => JSONContent, string]> = {
  "a paragraph": [(words) => p(words), "<p>@</p>"],
  "a line of a paragraph": [
    (words) => p("Notes:", lineBreak, words, lineBreak, "Done"),
    "<p>Notes:<br>@<br>Done</p>",
  ],
  "a heading": [(words) => block("heading", words), "<h1>@</h1>"],
  "a list": [(words) => block("bulletList", block("listItem", p(words))), "<ul><li>@</li></ul>"],
  "a quote": [(words) => block("blockquote", p(words)), "<blockquote><p>@</p></blockquote>"],
  bold: [(words) => p("See ", text(words, "bold"), " today"), "<p>See <strong>@</strong> today</p>"],
  "a table": [
    (words) =>
      block(
        "table",
        block("tableRow", block("tableHeader", p("Note"))),
        block("tableRow", block("tableCell", p(words))),
      ),
    "<table><thead><tr><th>Note</th></tr></thead><tbody><tr><td>@</td></tr></tbody></table>",
  ],
};

for (const [place, [wrap, html]] of Object.entries(PLACES)) {
  test(`words typed in ${place} are the same when it's opened again`, () => {
    expect(TYPED.map((words) => reopened(wrap(words)))).toEqual(
      TYPED.map((words) => html.replace("@", () => escapeHtml(words))),
    );
  });
}

test("placeholders, prices and blanks are saved without backslashes FES AI would have to read around", () => {
  for (const words of ["[Customer name], [TBD] or [ ]", "Parts are $45 and labor is $90.", "Unit A_1, a_b_c", "38 F - rising #2"]) {
    expect(saved(p(words))).toBe(words);
  }
});

test("a typed formula becomes one, and prices beside it stay prices", () => {
  const formula = (latex: string) => `<span data-type="inline-math" data-latex="${latex}"></span>`;
  expect(reopened(p("2 x $45=$90, and $$P = V I$$"))).toBe(`<p>2 x $45=$90, and ${formula("P = V I")}</p>`);
  expect(reopened(p("So $x^2$ is ", { type: "inlineMath", attrs: { latex: "y" } }, ", at $$ to $$$ each"))).toBe(
    `<p>So ${formula("x^2")} is ${formula("y")}, at $$ to $$$ each</p>`,
  );
});

test("a link keeps its address and its words", () => {
  for (const [href, words] of [
    ["https://web.test/watch", "Video [v=2]"],
    ["https://en.wiki.test/Valve_(mechanics)", "Valve"],
    ["https://en.wiki.test/Valve_(mechanics)", "[PDF] Valve [2]"],
    ["https://en.wiki.test/Valve_(mechanics)", "https://en.wiki.test/Valve_(mechanics)"],
    ["https://web.test/~dana/a*b_", "https://web.test/~dana/a*b_"],
    ["https://web.test/~dana/_files", "$45=$90 deal"],
    ["https://web.test/?from=$5&to=$6=", "1) Manual"],
  ]) {
    expect(reopened(p("See ", text(words, link(href)), " first"))).toBe(
      `<p>See <a href="${escapeHtml(href)}">${escapeHtml(words)}</a> first</p>`,
    );
  }
});

test("an address typed without a link keeps every character", () => {
  for (const address of ["https://en.wiki.test/Valve_(mechanics)", "https://web.test/~dana/_files/a*b"]) {
    const html = `<a href="${address}">${address}</a>`;
    expect(reopened(p(`_See_ ${address}`))).toBe(`<p>_See_ ${html}</p>`);
    expect(reopened(p(address, lineBreak, "Done"))).toBe(`<p>${html} <br>Done</p>`);
  }
});

test("bold, italic or crossed out words at the start of a line stay that way", () => {
  const styles = { bold: "strong", italic: "em", strike: "s", code: "code" };
  for (const [mark, tag] of Object.entries(styles)) {
    const name = text("Dana, site manager", mark);
    const said = `<${tag}>Dana, site manager</${tag}> said</p>`;
    for (const [signed, html] of [
      [[p("It keeps tripping.", lineBreak, name, " said")], `<p>It keeps tripping.<br>${said}`],
      [[p("It keeps tripping."), p(name, " said")], `<p>It keeps tripping.</p><p>${said}`],
    ] as const) {
      expect(reopened(...signed)).toBe(html);
      expect(reopened(block("blockquote", ...signed))).toBe(`<blockquote>${html}</blockquote>`);
      expect(reopened(block("blockquote", block("blockquote", ...signed)), p("Next"))).toBe(
        `<blockquote><blockquote>${html}</blockquote></blockquote><p>Next</p>`,
      );
    }
  }
});

test("spaces at the start or the end of a line aren't saved", () => {
  const item = (...content: JSONContent[]) => block("bulletList", block("listItem", ...content));
  for (const [typed, html] of [
    [p("    Signed:"), "<p>Signed:</p>"],
    [p(text("    Signed:", "bold")), "<p><strong>Signed:</strong></p>"],
    [p("Signed:", lineBreak, "    Dana"), "<p>Signed:<br>Dana</p>"],
    [p("Signed:", lineBreak, " "), "<p>Signed:</p>"],
    [
      item(p(text(" Cooler", "bold")), item(p("Gasket"))),
      "<ul><li><strong>Cooler</strong><ul><li>Gasket</li></ul></li></ul>",
    ],
  ] as const) {
    expect(reopened(typed).replace(/\n/g, "")).toBe(html);
  }
});

test("a line that looks like a list or a table is words, whatever style it has", () => {
  expect(reopened(p(text("1. Scope of work", "underline")))).toBe("<p>1. Scope of work</p>");
  expect(reopened(p("Steps:", lineBreak, text("1. Turn", "bold"), " it off"))).toBe(
    "<p>Steps:<br><strong>1. Turn</strong> it off</p>",
  );
  expect(reopened(p("Steps:", lineBreak, text("1.", "bold"), "Turn it off"))).toBe(
    "<p>Steps:<br><strong>1</strong>.Turn it off</p>",
  );
  expect(reopened(p("Unit | Temp", lineBreak, "| --- | --- |"))).toBe("<p>Unit | Temp<br>| --- | --- |</p>");
});

test("a line break in a heading is saved as a space, and one at the end of a block isn't saved", () => {
  expect(saved(block("heading", "Walk-in", lineBreak, "- cooler #", lineBreak))).toBe("# Walk-in \\- cooler \\#");
  expect(saved(p("Walk-in", lineBreak, lineBreak))).toBe("Walk-in");
});

test("StarterKit's options still reach its parts", () => {
  const { extensions } = new Editor({
    element: null,
    extensions: [DocumentKit.configure({ link: { openOnClick: false }, heading: false })],
    content: p(),
  }).extensionManager;
  expect(extensions.find(({ name }) => name === "link")?.options.openOnClick).toBe(false);
  expect(extensions.some(({ name }) => name === "heading")).toBe(false);
});
