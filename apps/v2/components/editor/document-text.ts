import type { Node } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";

/* How the words in a document are saved.

   Documents are saved as Markdown, and what someone types has to come back the
   way they typed it. tiptap-markdown misses some of what Markdown reads its own
   way: the blanks on a form ("____"), "1) ", and a list or a heading typed after
   a line break. It also saves "[Site]" as "\[Site\]", which is how models write
   formulas. Dollar signs are left alone, because "$$x^2$$" is how to type a
   formula, unless they are a price range. */

/** The parts of the Markdown writer used here. The package ships no types. */
type Writer = {
  /** Nothing is written yet of the paragraph or list item. */
  atBlockStart: boolean;
  /** Inside "<https://…>", where a backslash is part of the address. */
  inAutolink?: boolean;
  write(text: string): void;
  text(text: string, escape: boolean): void;
  renderInline(node: Node): void;
  closeBlock(node: Node): void;
};

/** A web address typed out in full. A backslash in one is read as part of it. */
const ADDRESS = /((?:https?|ftp):\/\/[\p{L}\d][\p{L}\d.-]*(?:[:/?#][^\s<>]*)?)/u;

/** "$$ to $$$" or "$$-$$$", which would open as a formula. */
const PRICE_RANGE = /(?<!\$)\$\$+(?:[ ,/–—-]|to|or|and)+\$\$+(?!\$)/g;

const isLetterOrDigit = (character = "") => /[^\W_]/.test(character);

const isLink = (node: Node) => node.marks.some(({ type }) => type.name === "link");

/** Whether a mark is written before this text. An underline has none in Markdown. */
const isStyled = (node: Node) => node.marks.some(({ type }) => type.name !== "underline");

/** Whether only line breaks and spaces follow. At the end of a block they aren't saved. */
function isLast(parent: Node, index: number): boolean {
  for (let i = index + 1; i < parent.childCount; i += 1) {
    const { type, text } = parent.child(i);
    if (type.name !== "hardBreak" && text?.trim() !== "") return false;
  }
  return true;
}

/** Whether Markdown leaves this text's square brackets alone. It doesn't if one
 *  has no partner, or if what follows could make it a link or an address. */
function bracketsAreText(text: string, next: Node | null): boolean {
  let open = 0;
  for (const character of text) {
    if (character === "[") open += 1;
    if (character === "]" && --open < 0) return false;
  }
  return open === 0 && !/\][(:]/.test(text) && !(text.endsWith("]") && next?.isText);
}

/** At the start of a line: a heading, a list, a line under a heading or a
 *  table's header, and spaces that would make it code. */
function escapeLineStart(text: string): string {
  return text
    .replace(/^[ \t]+/, "")
    .replace(/^(#{1,6}|[-+])(?=\s|$)/, "\\$1")
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2")
    .replace(/^([\s|:]*)([-=])(?=[\s|:=-]*$)/, "$1\\$2");
}

function writeText(state: Writer, node: Node, parent: Node, index: number) {
  const words = node.text ?? "";
  if (state.inAutolink) return state.text(words, false);

  const inLink = isLink(node);
  const keepBrackets = bracketsAreText(words, inLink ? null : parent.maybeChild(index + 1));
  const escape = (part: string) => {
    const text = part
      .replace(/[`*\\~]|&(?=#?\w+;)/g, "\\$&")
      .replace(PRICE_RANGE, (range) => range.replace(/\$/g, "\\$&"))
      .replace(/_/g, (blank, at: number, all: string) =>
        isLetterOrDigit(all[at - 1]) && isLetterOrDigit(all[at + 1]) ? blank : "\\_",
      )
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    return keepBrackets ? text : text.replace(inLink ? /[[\]]/g : /\[/g, "\\$&");
  };

  let text = inLink
    ? escape(words)
    : words
        .split(ADDRESS)
        .map((part, i) => (i % 2 === 1 ? part : escape(part)))
        .join("");
  const startsLine = index === 0 || parent.child(index - 1).type.name === "hardBreak";
  if (state.atBlockStart || (startsLine && !isStyled(node))) text = escapeLineStart(text);
  /* "## Serial #" is read as "Serial". */
  if (parent.type.name === "heading" && isLast(parent, index)) {
    text = text.replace(/(^|\s)(#+\s*)$/, "$1\\$2");
  }
  state.text(text, false);
}

/** Writes what a line begins with, such as "> " in a quote. tiptap-markdown looks
 *  there for the bold or italic mark that follows, and would write over it. */
const startLine = (state: Writer) => state.write("");

/** Leaves out the spaces in front. They can turn a paragraph into code, or put
 *  what's under it outside its list. */
function writeParagraph(state: Writer, node: Node) {
  const spaces = node.textBetween(0, node.content.size, "", ".").search(/\S|$/);
  if (node.childCount > 0) startLine(state);
  state.renderInline(node.cut(spaces));
  state.closeBlock(node);
}

/** A heading in Markdown is one line, so there a line break becomes a space. */
function writeLineBreak(state: Writer, _node: Node, parent: Node, index: number) {
  if (isLast(parent, index)) return;
  if (parent.type.name === "heading") return state.write(" ");
  const before = parent.maybeChild(index - 1);
  /* The space keeps the backslash out of an address. */
  const afterAddress = before?.text && !isLink(before) && before.text.split(ADDRESS).at(-1) === "";
  state.write(afterAddress ? " \\\n" : "\\\n");
  startLine(state);
}

const WRITERS: Record<string, unknown> = {
  text: writeText,
  paragraph: writeParagraph,
  hardBreak: writeLineBreak,
};

/** StarterKit, with text, paragraphs and line breaks saved as above. */
export const DocumentKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      const serialize = WRITERS[extension.name];
      return serialize ? extension.extend({ addStorage: () => ({ markdown: { serialize } }) }) : extension;
    });
  },
});
