import { Node as Extension } from "@tiptap/react";
import type { Node } from "@tiptap/pm/model";

/* How the words of a document are saved.

   prosemirror-markdown puts a backslash before every square bracket, so
   "[see note 2]" was saved as `\[see note 2\]`. A model writes a formula in
   LaTeX the same way, and it opened as one. Here a closing bracket never gets
   a backslash, so nothing a person writes can open as a formula. */

/** The parts of the Markdown writer used here. The package ships no types. */
type Writer = { out: string; text(text: string): void };

/** In order: any other character with a backslash, a pair of brackets that
 *  can't be read as a link or its address, and a closing bracket. */
const BRACKETS = /\\[^[\]]|\\\[((?:[^\\]|\\[^[\]])*)\\\](?!\\\[|[(:]|$)|\\\]/g;

/** Takes away the backslashes that brackets don't need. */
function plainBrackets(escaped: string, { inLink, isLast }: { inLink: boolean; isLast: boolean }): string {
  /* A plain "]" would end the text of a link too early. */
  if (inLink) return escaped.replace(/\\[^]/g, (match) => (match === "\\]" ? "&#93;" : match));
  /* The next part of the paragraph can begin with "(". A space stands for its
     end, where nothing follows. */
  const plain = (isLast ? `${escaped} ` : escaped).replace(BRACKETS, (match, inside?: string) => {
    if (inside !== undefined) return `[${inside}]`;
    return match === "\\]" ? "]" : match;
  });
  return isLast ? plain.slice(0, -1) : plain;
}

export const DocumentText = Extension.create({
  name: "text",
  group: "inline",

  addStorage() {
    return {
      markdown: {
        serialize(state: Writer, node: Node, parent: Node, index: number) {
          /* Writes what is still due before the text, like a list marker. */
          state.text("");
          const before = state.out;
          state.text((node.text ?? "").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
          const inLink = node.marks.some((mark) => mark.type.name === "link");
          const isLast = index === parent.childCount - 1;
          state.out = before + plainBrackets(state.out.slice(before.length), { inLink, isLast });
        },
      },
    };
  },
});
