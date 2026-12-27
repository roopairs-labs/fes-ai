// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";

import { getMarkdown } from "./editor-markdown";
import { registerMathParsing } from "./markdown-it-math";
import { BlockMath, InlineMath } from "./math-extension";

/* Which `$$` in a document's text become formulas when it opens. */

function editorWith(...content: JSONContent[]) {
  return new Editor({
    element: null,
    extensions: [StarterKit, InlineMath, BlockMath, Markdown.configure({ html: false, linkify: true, breaks: true })],
    content: { type: "doc", content },
  });
}

/** The parser the document editor uses. */
function parser() {
  const { storage } = editorWith({ type: "paragraph" }) as unknown as {
    storage: { markdown: { parser: { md: Parameters<typeof registerMathParsing>[0] & ParserInside } } };
  };
  const { md } = storage.markdown.parser;
  registerMathParsing(md);
  return md;
}
type ParserInside = {
  render: (text: string) => string;
  block: { State: new (...args: unknown[]) => { bMarks: number[] } };
};

/** The page a text opens as, with `[x]` for a formula among the words and
 *  `[[x]]` for one that has its own line. */
function opened(text: string): string {
  return parser()
    .render(text)
    .replace(/<span data-type="inline-math" data-latex="([^"]*)"><\/span>/g, "[$1]")
    .replace(/<div data-type="block-math" data-latex="([^"]*)"><\/div>\n?/g, "[[$1]]");
}

test("a formula with a line or lines of its own is a block", () => {
  expect(opened("$$x$$")).toBe("[[x]]");
  expect(opened("$$\nx\n+ y\n$$")).toBe("[[x\n+ y]]");
  expect(opened("$$x\n+ y$$")).toBe("[[x\n+ y]]");
  expect(opened("The load is\n$$x$$")).toBe("<p>The load is</p>[[x]]");
  expect(opened("> $$x$$")).toBe("<blockquote>[[x]]</blockquote>");
  expect(opened("1. The load:\n   $$x$$\n2. Done")).toBe("<ol><li>The load:[[x]]</li><li>Done</li></ol>");
});

test("two formulas in a sentence stay two", () => {
  expect(opened("$$P_1$$ is the pressure at $$T_1$$")).toBe("<p>[P_1] is the pressure at [T_1]</p>");
});

test("a formula that begins a paragraph leaves the paragraphs below alone", () => {
  expect(opened("$$P_1$$ is the pressure.\n\nThe heat is $$Q$$")).toBe(
    "<p>[P_1] is the pressure.</p><p>The heat is [Q]</p>",
  );
});

test("a formula that begins a list item stays in it", () => {
  expect(opened("1. $$Q$$\n2. $$P$$\n3. Done")).toBe("<ol><li>[Q]</li><li>[P]</li><li>Done</li></ol>");
  expect(opened("1. $$\n   Q\n   + b\n   $$\n   where Q is heat\n2. Done")).toBe(
    "<ol><li>[Q\n+ b]<br>where Q is heat</li><li>Done</li></ol>",
  );
});

test("a formula in a list item is still there after a save", () => {
  const saved = (latex: string) => {
    const formula = { type: "inlineMath", attrs: { latex } };
    const words = [{ type: "hardBreak" }, { type: "text", text: "where Q is heat" }];
    const item = { type: "listItem", content: [{ type: "paragraph", content: [formula, ...words] }] };
    return getMarkdown(editorWith({ type: "orderedList", attrs: { tight: true }, content: [item] }));
  };

  expect(opened(saved("Q\n+ b"))).toBe("<ol><li>[Q + b]<br>where Q is heat</li></ol>");
  expect(opened(saved("Q % heat\n= b"))).toBe("<ol><li>[Q % heat\n= b]<br>where Q is heat</li></ol>");
  expect(opened(saved("a \\\\% first\nb"))).toBe("<ol><li>[a \\\\% first\nb]<br>where Q is heat</li></ol>");
});

test("a formula after Shift+Enter stays in its paragraph", () => {
  expect(opened("The load is\\\n$$x$$ here")).toBe("<p>The load is<br>[x] here</p>");
  expect(opened("The load is\\\n$$x$$")).toBe("<p>The load is<br>[x]</p>");
  expect(opened("The load is\\\n$$x\n+ y$$")).toContain("[[x\n+ y]]");
});

test("a formula that never closes is text, and the next one is still a formula", () => {
  expect(opened("$$x = 1\n\nSo $$y$$ holds.\n\n$$z$$")).toBe("<p>$$x = 1</p><p>So [y] holds.</p>[[z]]");
});

test("price marks are text", () => {
  expect(opened("$$ mid-range\n$$$ expensive")).toBe("<p>$$ mid-range</p><p>$$$ expensive</p>");
  expect(opened("- $$\n- $$$$")).toBe("<ul><li>$$</li><li>$$$$</li></ul>");
  expect(opened("$$ mid-range\n$$$ expensive\n$$$$ luxury")).toBe(
    "<p>$$ mid-range</p><p>$$$ expensive</p><p>$$$$ luxury</p>",
  );
  expect(opened("$$ mid-range\n$$$$ luxury")).toBe("<p>$$ mid-range</p><p>$$$$ luxury</p>");
});

test("a long document of formulas that never close is read about once", () => {
  const md = parser();
  const { State } = md.block;
  let reads = 0;
  md.block.State = function (...args: unknown[]) {
    const state = new State(...args);
    state.bMarks = new Proxy(state.bMarks, {
      get: (marks, line) => {
        reads += 1;
        return Reflect.get(marks, line);
      },
    });
    return state;
  } as unknown as typeof State;

  md.render("$$x\n".repeat(1_000));
  expect(reads).toBeLessThan(100_000);
});
