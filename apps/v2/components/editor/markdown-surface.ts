import { createDocument, type Editor } from "@tiptap/react";
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

import { changeDocument, replaceDocument, type Range } from "@/components/editor/document-changes";
import type { Surface } from "@/lib/document-sync";
import { normalizeMathDelimiters } from "@/lib/normalize-math";

type MarkdownStorage = {
  parser: { parse: (markdown: string) => string };
  serializer: { serialize: (doc: ProseNode) => string };
};

/** Lets a document's newer text into the editor while someone types in it. */
export function markdownSurface(editor: Editor, flash: (changed: Range[]) => void): Surface {
  const { parser, serializer } = (editor.storage as unknown as { markdown: MarkdownStorage }).markdown;
  const parse = (markdown: string) =>
    createDocument(parser.parse(normalizeMathDelimiters(markdown)), editor.schema);
  const write = (doc: ProseNode) => serializer.serialize(doc);
  /** How it opens once it's saved, without what Markdown can't hold. */
  const reopened = (doc: ProseNode) => parse(write(doc));

  /* Not reported as typing, and not something to undo: undo takes back what
     the person did. */
  const show = (transaction: Transaction) =>
    editor.view.dispatch(
      transaction
        .setStoredMarks(editor.state.storedMarks)
        .setMeta("preventUpdate", true)
        .setMeta("addToHistory", false),
    );

  return {
    isCode: false,
    isComposing: () => editor.view.composing,
    normalize: (markdown) => write(parse(markdown)),
    replace(markdown, { flash: canFlash = false } = {}) {
      const { state } = editor;
      if (write(state.doc) === markdown) return markdown;
      const written = reopened(state.doc);
      const wanted = parse(markdown);
      if (written.eq(wanted)) return write(state.doc);

      const change = changeDocument(state, written, wanted);
      if (change && write(reopened(change.transaction.doc)) === write(reopened(wanted))) {
        show(change.transaction);
        if (canFlash) flash(change.changed);
      } else {
        show(replaceDocument(state, wanted));
        if (canFlash) flash([]);
      }
      return write(editor.state.doc);
    },
  };
}
