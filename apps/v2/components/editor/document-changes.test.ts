// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { getSchema, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";

import { DocumentTables } from "./document-table";
import { changeDocument } from "./document-changes";

/* A newer version goes into an open document around the caret. */

const schema = getSchema([StarterKit, DocumentTables]);
const text = (words: string, ...marks: string[]): JSONContent => ({
  type: "text",
  text: words,
  marks: marks.map((type) => ({ type })),
});
const paragraph = (...content: (string | JSONContent)[]): JSONContent => ({
  type: "paragraph",
  content: content.map((part) => (typeof part === "string" ? text(part) : part)),
});
const heading = (words: string): JSONContent => ({ type: "heading", attrs: { level: 2 }, content: [text(words)] });
const list = (...items: string[]): JSONContent => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [paragraph(item)] })),
});
const table = (...rows: string[][]): JSONContent => ({
  type: "table",
  content: rows.map((cells) => ({
    type: "tableRow",
    content: cells.map((cell) => ({ type: "tableCell", content: [paragraph(cell)] })),
  })),
});
const doc = (...content: JSONContent[]) => schema.nodeFromJSON({ type: "doc", content });

/** Changes a document that has the caret right after `caret`, and says which
 *  words are before the caret afterwards. */
function change(before: ProseNode, wanted: ProseNode, caret: string, written = before) {
  let at = -1;
  before.descendants((node, start) => {
    if (node.isText && node.text!.includes(caret)) at = start + node.text!.indexOf(caret) + caret.length;
  });
  const state = EditorState.create({ doc: before, selection: TextSelection.create(before, at) });
  const { transaction, changed } = changeDocument(state, written, wanted)!;
  const { $head } = transaction.selection;
  return {
    doc: transaction.doc,
    beforeCaret: $head.parent.textBetween(0, $head.parentOffset),
    changed: changed.map(({ from, to }) => transaction.doc.textBetween(from, to, "|")),
  };
}

describe("the caret stays where the person types", () => {
  const before = doc(paragraph("Eggs: 10"), paragraph("Milk: 6 gallons"), paragraph("Butter: 4"));

  test("when other paragraphs change, come and go", () => {
    const wanted = doc(paragraph("Order list"), paragraph("Eggs: 12"), paragraph("Milk: 6 gallons"), paragraph("Bread: 9"));
    const result = change(before, wanted, "Milk: 6 gal");
    expect(result.doc.eq(wanted)).toBe(true);
    expect(result.beforeCaret).toBe("Milk: 6 gal");
  });

  test("when its own paragraph changes on both sides of it", () => {
    const wanted = doc(paragraph("Eggs: 10"), paragraph("Whole milk: 6 gallons a week"), paragraph("Butter: 4"));
    const result = change(before, wanted, "Milk: 6 gal");
    expect(result.doc.eq(wanted)).toBe(true);
    expect(result.beforeCaret).toBe("Whole milk: 6 gal");
    expect(result.changed).toEqual(["Whole milk", " a week"]);
  });

  test("when a paragraph is added above and its own changes too", () => {
    const wanted = doc(paragraph("Eggs: 10"), paragraph("From the farm"), paragraph("Milk: 8 gallons"), paragraph("Butter: 4"));
    const result = change(before, wanted, "Milk: 6 gallons");
    expect(result.doc.eq(wanted)).toBe(true);
    expect(result.beforeCaret).toBe("Milk: 8 gallons");
  });

  test("when its paragraph becomes a heading, turns bold or moves into a list", () => {
    const [eggs, butter] = [paragraph("Eggs: 10"), paragraph("Butter: 4")];
    for (const line of [heading("Milk: 6 gallons"), paragraph(text("Milk: 6 gallons", "bold")), list("Milk: 6 gallons")]) {
      const wanted = doc(eggs, line, butter);
      const result = change(before, wanted, "Milk: 6 gallons");
      expect(result.doc.eq(wanted)).toBe(true);
      expect(result.beforeCaret).toBe("Milk: 6 gallons");
    }
  });

  test("in a list and in a table", () => {
    const items = change(doc(list("Eggs", "Milk")), doc(list("Eggs", "Bread", "Milk", "Tea")), "Mil");
    expect(items.beforeCaret).toBe("Mil");
    const cells = change(doc(table(["Unit", "Temp"], ["Cooler", "38"])), doc(table(["Unit", "Temp"], ["Freezer", "0"], ["Cooler", "39"])), "Coo");
    expect(cells.beforeCaret).toBe("Coo");
  });
});

test("a space just typed and an empty new line stay", () => {
  const typed = doc(paragraph("Eggs: 10 and "), paragraph(), paragraph("Milk: 6"));
  const written = doc(paragraph("Eggs: 10 and"), paragraph("Milk: 6"));
  const wanted = doc(paragraph("Eggs: 12 and"), paragraph("Milk: 8"), paragraph("Tea"));
  const result = change(typed, wanted, "and ", written);
  expect(result.doc.toJSON()).toEqual(
    doc(paragraph("Eggs: 12 and "), paragraph(), paragraph("Milk: 8"), paragraph("Tea")).toJSON(),
  );
  expect(result.beforeCaret).toBe("Eggs: 12 and ");
});

test("any document becomes any other", () => {
  let state = 7;
  const random = (below: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
  const words = () => Array.from({ length: 1 + random(5) }, () => ["oil", "tea", "rice", "10", "."][random(5)]).join(" ");
  const block = () =>
    [
      () => paragraph(words()),
      () => paragraph(words(), text(words(), "bold")),
      () => heading(words()),
      () => list(...Array.from({ length: 1 + random(3) }, words)),
      () => table([words(), words()], [words(), words()]),
      () => ({ type: "codeBlock", content: [text(words())] }),
      () => ({ type: "horizontalRule" }),
    ][random(7)]();
  for (let round = 0; round < 3000; round += 1) {
    const blocks = Array.from({ length: 1 + random(6) }, block);
    const changed = blocks.flatMap((old) => [[old], [block()], [], [old, block()], [block(), old]][random(5)]);
    const [before, wanted] = [doc(...blocks), doc(...(changed.length ? changed : [block()]))];
    const result = changeDocument(EditorState.create({ doc: before }), before, wanted);
    expect(result?.transaction.doc.toJSON()).toEqual(wanted.toJSON());
  }
});
