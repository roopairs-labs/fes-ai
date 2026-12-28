import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import type { Range } from "@/components/editor/document-changes";

/**
 * A tiny ProseMirror plugin that paints transient highlight decorations over
 * whatever ranges whirl just changed, so an incoming edit is *seen*, not missed.
 * The decorations carry a CSS class (`edit-flash`) whose keyframes — defined in
 * app.css — fade the highlight out on their own; we just clear the set after.
 */
export const editHighlightKey = new PluginKey<DecorationSet>("editHighlight");

export const EditHighlight = Extension.create({
  name: "editHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: editHighlightKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, old) {
            const meta = tr.getMeta(editHighlightKey) as
              { decorations: DecorationSet } | undefined;
            if (meta) return meta.decorations;
            return old.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations(state) {
            return editHighlightKey.getState(state);
          },
        },
      }),
    ];
  },
});

/** Flash a highlight over the given ranges. */
export function flashEditHighlight(editor: Editor, ranges: Range[]) {
  const decorations = DecorationSet.create(
    editor.state.doc,
    ranges.map(({ from, to }) => Decoration.inline(from, to, { class: "edit-flash" })),
  );
  editor.view.dispatch(
    editor.state.tr.setMeta(editHighlightKey, { decorations }),
  );
}

/** Clear any active edit highlights. */
export function clearEditHighlight(editor: Editor) {
  editor.view.dispatch(
    editor.state.tr.setMeta(editHighlightKey, {
      decorations: DecorationSet.empty,
    }),
  );
}
