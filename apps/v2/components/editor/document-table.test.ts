// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { TableKit } from "@tiptap/extension-table";
import { Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";

import { DocumentTable } from "./document-table";
import { getMarkdown } from "./editor-markdown";
import { GatedImage } from "./gated-image";
import { BlockMath, InlineMath } from "./math-extension";

/* Whatever a person does to a table in a document, the saved text still has
   the table, with every word where it was. */

const text = (words: string, ...marks: string[]): JSONContent => ({
  type: "text",
  text: words,
  marks: marks.map((type) => ({ type })),
});
const block = (type: string, ...content: (string | JSONContent)[]): JSONContent => ({
  type,
  content: content.map((part) => (typeof part === "string" ? text(part) : part)),
});
const p = (...content: (string | JSONContent)[]) => block("paragraph", ...content);
const lineBreak = { type: "hardBreak" };
const cell = (type: string, content: (string | JSONContent)[]) =>
  block(type, ...content.map((part) => (typeof part === "string" ? (part ? p(part) : p()) : part)));
const th = (...content: (string | JSONContent)[]) => cell("tableHeader", content);
const td = (...content: (string | JSONContent)[]) => cell("tableCell", content);
const row = (...cells: JSONContent[]) => block("tableRow", ...cells);
const table = (...rows: JSONContent[]) => block("table", ...rows);
const HEADER = row(th("Unit"), th("Temp"));

function editorWith(...content: JSONContent[]) {
  return new Editor({
    element: null,
    extensions: [
      StarterKit,
      GatedImage,
      DocumentTable,
      TableKit.configure({ table: false }),
      InlineMath,
      BlockMath,
      Markdown.configure({ html: false, breaks: true }),
    ],
    content: { type: "doc", content },
  });
}
const saved = (...content: JSONContent[]) => getMarkdown(editorWith(...content)).trimEnd();

test("an ordinary table is written as before", () => {
  expect(saved(p("Log"), table(HEADER, row(td("Cooler 1"), td("38 F")), row(td(""), td("- 4 F"))), p("End"))).toBe(
    "Log\n\n| Unit | Temp |\n| --- | --- |\n| Cooler 1 | 38 F |\n|  | \\- 4 F |\n\nEnd",
  );
});

test("without a header row, the first row becomes the header", () => {
  expect(saved(table(row(td("Site"), td("Hours")), row(td("Fremont"), td("41"))))).toBe(
    "| Site | Hours |\n| --- | --- |\n| Fremont | 41 |",
  );
});

test("a row above the header, and headings down the side, keep their words", () => {
  expect(saved(table(row(td(""), td("")), HEADER, row(th("Cooler 1"), td("38 F"))))).toBe(
    "|  |  |\n| --- | --- |\n| Unit | Temp |\n| Cooler 1 | 38 F |",
  );
});

test("several lines in a cell stay in the cell", () => {
  const list = (type: string, ...items: string[]) => block(type, ...items.map((item) => block("listItem", p(item))));
  const cells = [
    td("Cooler 1", "checked at noon"),
    td(p("38 F", lineBreak, "rising")),
    td(p(text("door", "bold"), { ...lineBreak, marks: [{ type: "bold" }] }, text("open", "bold"))),
    td("Parts", list("bulletList", "gasket", "fan"), list("orderedList", "order", "fit")),
    td(block("codeBlock", "E1\nE2")),
    td("Cooler 2", ""),
  ];
  expect(saved(table(HEADER, ...cells.map((lines) => row(lines, td("x"))))).split("\n").slice(2)).toEqual([
    "| Cooler 1<br>checked at noon | x |",
    "| 38 F<br>rising | x |",
    "| **door**<br>**open** | x |",
    "| Parts<br>- gasket<br>- fan<br>1. order<br>2. fit | x |",
    "| `E1`<br>`E2` | x |",
    "| Cooler 2 | x |",
  ]);
});

test("bold and italic in one cell put nothing in the next", () => {
  expect(saved(table(HEADER, row(td(p(text("door", "bold", "italic"), text(" open"))), td("")), row(td(""), td(p(text("38 F", "bold"))))))).toBe(
    "| Unit | Temp |\n| --- | --- |\n| ***door*** open |  |\n|  | **38 F** |",
  );
});

test("a photo in a cell is kept, beside its words", () => {
  const photo = { type: "image", attrs: { src: "https://img.test/a.png", alt: "door" } };
  expect(saved(table(HEADER, row(td(photo), td("Before", photo, "after", "38 F"))))).toBe(
    "| Unit | Temp |\n| --- | --- |\n| ![door](https://img.test/a.png) | Before ![door](https://img.test/a.png) after<br>38 F |",
  );
});

test("merged cells leave blanks", () => {
  const wide = { ...td("Closed all week"), attrs: { colspan: 2 } };
  const tall = { ...td("Fremont"), attrs: { rowspan: 2 } };
  expect(saved(table(HEADER, row(wide), row(tall, td("41")), row(td("38"))))).toBe(
    "| Unit | Temp |\n| --- | --- |\n| Closed all week |  |\n| Fremont | 41 |\n|  | 38 |",
  );
});

test("a bar, a tag or a formula typed in a cell doesn't break the row", () => {
  const formula = (type: string, latex: string) => ({ type, attrs: { latex } });
  expect(
    saved(table(HEADER, row(td("1/2 | 3/4 HP"), td("<br>")), row(td(p(formula("inlineMath", "x^2"))), td(formula("blockMath", "a\n= b"))))),
  ).toBe(
    "| Unit | Temp |\n| --- | --- |\n| 1/2 \\| 3/4 HP | &lt;br&gt; |\n| $$x^2$$ | $$ a = b $$ |",
  );
});

test("a column keeps its alignment", () => {
  const right = { align: "right" };
  expect(saved(table(row(th("Unit"), { ...th("Temp"), attrs: right }), row(td("Cooler 1"), { ...td("38 F"), attrs: right })))).toBe(
    "| Unit | Temp |\n| --- | ---: |\n| Cooler 1 | 38 F |",
  );
});

test("a table inside a list stays in the list", () => {
  expect(saved(block("bulletList", block("listItem", p("Log"), table(HEADER, row(td("Cooler 1", "noon"), td("38 F"))))))).toBe(
    "- Log\n\n  | Unit | Temp |\n  | --- | --- |\n  | Cooler 1<br>noon | 38 F |",
  );
});

test("a line break in a cell is read back, and nothing else is read as HTML", () => {
  const editor = editorWith(p("Log"));
  const { md } = (editor.storage as unknown as { markdown: { parser: { md: { render: (text: string) => string } } } })
    .markdown.parser;
  const setUp = DocumentTable.storage.markdown.parse.setup as (parser: unknown) => void;
  setUp(md);
  setUp(md);
  const html = md.render("a<br>b\n\n| a |\n| --- |\n| **one<br>two**<BR />three &lt;br&gt; <b>four</b> `<br>` |");
  expect(html).toContain("<p>a&lt;br&gt;b</p>");
  expect(html).toContain(
    "<td><strong>one<br>two</strong><br>three &lt;br&gt; &lt;b&gt;four&lt;/b&gt; <code>&lt;br&gt;</code></td>",
  );
});
