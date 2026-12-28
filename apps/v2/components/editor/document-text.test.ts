// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";

import { normalizeMathDelimiters } from "@/lib/normalize-math";

import { DocumentText } from "./document-text";
import { getMarkdown } from "./editor-markdown";
import { registerMathParsing } from "./markdown-it-math";
import { BlockMath, InlineMath } from "./math-extension";

/* Square brackets in a document are the same after a save and a reload. */

const LINK = { type: "link", attrs: { href: "https://parts.test/a" } };
const text = (words: string, ...marks: { type: string }[]): JSONContent => ({ type: "text", text: words, marks });

function editorWith(content: JSONContent[]) {
  return new Editor({
    element: null,
    extensions: [
      StarterKit.configure({ text: false }),
      DocumentText,
      InlineMath,
      BlockMath,
      Markdown.configure({ html: false, linkify: true, breaks: true }),
    ],
    content: { type: "doc", content: [{ type: "paragraph", content }] },
  });
}
const saved = (...content: (string | JSONContent)[]) =>
  getMarkdown(editorWith(content.map((part) => (typeof part === "string" ? text(part) : part))));

type Parser = Parameters<typeof registerMathParsing>[0] & { render(text: string): string };
const { md } = (editorWith([text("x")]).storage as unknown as { markdown: { parser: { md: Parser } } }).markdown.parser;
registerMathParsing(md);
/** The page a saved text opens as. */
const opened = (markdown: string) => md.render(normalizeMathDelimiters(markdown)).trim();

test("brackets are saved the way they were written", () => {
  for (const words of ["Clean the coil [see note 2] first", "[ ] Fan", "[x] Fan [ ] Belt", "[x = 5]", "Rows [1], [2]"]) {
    expect(saved(words)).toBe(words);
  }
});

test("a document opens with the words it was saved with", () => {
  const parts = ["[", "]", "[", "]", "(", ")", ":", " ", "a", "\\", "x = 5", "\\frac", "_", "*", "!", "/b"];
  const editor = editorWith([text("x")]);
  let seed = 7;
  const pick = (count: number) => (seed = (seed * 48271) % 2147483647) % count;
  for (let round = 0; round < 1000; round += 1) {
    const middle = Array.from({ length: 1 + pick(9) }, () => parts[pick(parts.length)]).join("");
    const words = `${pick(2) ? "[" : "a"}${middle}z`;
    editor.commands.setContent({ type: "paragraph", content: [text(words)] });
    expect(opened(getMarkdown(editor))).toBe(`<p>${words}</p>`);
  }
});

test("brackets that would read as a link keep a backslash", () => {
  expect(saved("[a](b)")).toBe("\\[a](b)");
  expect(saved("[a]: b")).toBe("\\[a]: b");
  expect(saved("[a]", text("(b)", { type: "bold" }))).toBe("\\[a]**(b)**");
});

test("brackets in and around a link stay, and so does the link", () => {
  const link = (words: string) => `<a href="https://parts.test/a">${words}</a>`;
  expect(opened(saved(text("Fan [front]", LINK), " and more"))).toBe(`<p>${link("Fan [front]")} and more</p>`);
  expect(opened(saved(text("a]b", LINK)))).toBe(`<p>${link("a]b")}</p>`);
  expect(opened(saved("[see ", text("this", LINK), "]"))).toBe(`<p>[see ${link("this")}]</p>`);
});
