import type { Node } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";

/* How the words in a document are saved.

   Documents are saved as Markdown, and what someone types has to come back the
   way they typed it. tiptap-markdown misses some of what Markdown reads its own
   way: the blanks on a form ("____"), "1) ", and a list or a heading typed after
   a line break. It also saves "[Site]" as "\[Site\]", which is how models write
   formulas. Dollar signs are left alone: "$$x^2$$" is how to type a formula. */

/** The parts of the Markdown writer used here. The package ships no types. */
type Writer = {
  out: string;
  /** Nothing is written yet of the paragraph or list item. */
  atBlockStart: boolean;
  /** Inside "<https://…>", where a backslash is part of the address. */
  inAutolink?: boolean;
  write(text: string): void;
  text(text: string, escape: boolean): void;
};

/** A web address typed out in full. A backslash in one is read as part of it. */
const ADDRESS = /((?:https?|ftp):\/\/[\p{L}\d][\p{L}\d.-]*(?:[:/?#][^\s<>]*)?)/u;

const isLetterOrDigit = (character = "") => /[^\W_]/.test(character);

const isLink = (node: Node) => node.marks.some(({ type }) => type.name === "link");

/** Whether only line breaks follow. At the end of a block they aren't saved. */
function isLast(parent: Node, index: number): boolean {
  for (let i = index + 1; i < parent.childCount; i += 1) {
    if (parent.child(i).type.name !== "hardBreak") return false;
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
  return open === 0 && !/\][([:]/.test(text) && !(text.endsWith("]") && next?.isText);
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
  const keepBrackets = bracketsAreText(words, parent.maybeChild(index + 1));
  const escape = (part: string) => {
    const text = part
      .replace(/[`*\\~]|&(?=#?\w+;)/g, "\\$&")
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
  const afterBreak = parent.maybeChild(index - 1)?.type.name === "hardBreak";
  if (state.atBlockStart || afterBreak) text = escapeLineStart(text);
  /* "## Serial #" is read as "Serial". */
  if (parent.type.name === "heading" && isLast(parent, index)) {
    text = text.replace(/(^|\s)(#+\s*)$/, "$1\\$2");
  }
  state.text(text, false);
}

/** A heading in Markdown is one line, so there a line break becomes a space. */
function writeLineBreak(state: Writer, _node: Node, parent: Node, index: number) {
  if (isLast(parent, index)) return;
  if (parent.type.name === "heading") return state.write(" ");
  const before = parent.maybeChild(index - 1);
  /* The space keeps the backslash out of an address. */
  const afterAddress = before?.text && !isLink(before) && before.text.split(ADDRESS).at(-1) === "";
  state.write(afterAddress ? " \\\n" : "\\\n");
  /* Starts the next line, "> " in a quote included. tiptap-markdown looks there
     for the bold or italic mark that follows, and would write over the "> ". */
  state.write("");
}

const WRITERS: Record<string, unknown> = { text: writeText, hardBreak: writeLineBreak };

/** StarterKit, with text and line breaks saved as above. */
export const DocumentKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      const serialize = WRITERS[extension.name];
      return serialize ? extension.extend({ addStorage: () => ({ markdown: { serialize } }) }) : extension;
    });
  },
});
