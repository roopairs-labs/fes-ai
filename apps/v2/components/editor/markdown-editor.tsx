"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { AnimatePresence, motion } from "motion/react";
import { IconMessagePlus } from "@tabler/icons-react";

import { DocumentTables } from "@/components/editor/document-table";
import {
  EditHighlight,
  clearEditHighlight,
  flashEditHighlight,
} from "@/components/editor/edit-highlight";
import { getMarkdown } from "@/components/editor/editor-markdown";
import { GatedImage } from "@/components/editor/gated-image";
import { BlockMath, InlineMath } from "@/components/editor/math-extension";
import { MarkdownToolbar } from "@/components/editor/markdown-toolbar";
import { TableMenu } from "@/components/editor/table-menu";
import { normalizeMathDelimiters } from "@/lib/normalize-math";

/* Lives in its own module so consumers that only need the accessor (the
   download menu) don't drag TipTap in behind it. Re-exported here because
   this is where callers expect to find it. */
export { getMarkdown };

/** The text inserted going from `prev` to `next` (the changed middle span). */
function insertedSpan(prev: string, next: string): string {
  const max = Math.min(prev.length, next.length);
  let p = 0;
  while (p < max && prev[p] === next[p]) p += 1;
  let s = 0;
  while (
    s < max - p &&
    prev[prev.length - 1 - s] === next[next.length - 1 - s]
  ) {
    s += 1;
  }
  return next.slice(p, next.length - s);
}

/** A floating "add to chat" button anchored to the current text selection. */
type SelectionAnchor = {
  top: number;
  left: number;
  /** Under the text, because there was no room above it. */
  below: boolean;
  text: string;
};

/**
 * A TipTap rich-text editor that reads and writes Markdown. Hand it a
 * markdown string; it renders a fully editable WYSIWYG surface and reports
 * edits back as markdown via `onChange`. Editing is optional — leave
 * `onChange` off for a pristine read-only render.
 */
export function MarkdownEditor({
  value,
  revision = 0,
  onChange,
  editable = true,
  onEditorReady,
  stickToBottom = false,
  highlightEdits = false,
  onAddSelectionToChat,
}: {
  value: string;
  /** Goes up to show `value` again after typing, even if it's the same text. */
  revision?: number;
  onChange?: (markdown: string) => void;
  editable?: boolean;
  /** Surfaces the editor instance (e.g. so a parent toolbar can export it). */
  onEditorReady?: (editor: Editor | null) => void;
  /**
   * Keep the view pinned to the end as `value` grows — used while whirl
   * streams a document in, so the panel follows the text being written.
   */
  stickToBottom?: boolean;
  /**
   * When true, an externally-driven `value` change (whirl revising a
   * document) flashes a highlight over exactly the region that changed, so
   * the edit is seen as it lands rather than appearing out of nowhere.
   */
  highlightEdits?: boolean;
  /**
   * When provided, selecting text reveals a floating "add to chat" button
   * that hands the selected markdown back so the user can ask whirl to
   * revise it.
   */
  onAddSelectionToChat?: (selectedText: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<SelectionAnchor | null>(null);

  /* Position the floating button just above the end of the current
     selection, or just below it when the top of the editor would cut the
     button off, in coordinates relative to the editor container. Cleared
     when the selection collapses. */
  const refreshSelection = useCallback(
    (editor: Editor) => {
      if (!onAddSelectionToChat) return;
      const { from, to, empty } = editor.state.selection;
      const container = containerRef.current;
      if (empty || !container) {
        setSelection(null);
        return;
      }
      const text = editor.state.doc.textBetween(from, to, "\n").trim();
      if (!text) {
        setSelection(null);
        return;
      }
      const end = editor.view.coordsAtPos(to);
      const box = container.getBoundingClientRect();
      const above = end.top - box.top - 40;
      const below = above < 0;
      setSelection({
        top: container.scrollTop + (below ? end.bottom - box.top + 10 : above),
        left: Math.min(Math.max(end.left - box.left, 12), box.width - 140),
        below,
        text,
      });
    },
    [onAddSelectionToChat],
  );

  /* Math delimiters are canonicalized to `$$…$$` on the way in — so
     `\(…\)`, `\[…\]`, and math-looking single-`$` spans all typeset, and
     the editor only has to parse one form. */
  const normalized = useMemo(() => normalizeMathDelimiters(value), [value]);

  const editor = useEditor({
    editable,
    extensions: [
      StarterKit,
      /* Markdown `![alt](url)` images round-trip through tiptap-markdown
         once the node is registered. */
      GatedImage,
      DocumentTables,
      InlineMath,
      BlockMath,
      Markdown.configure({
        html: false,
        linkify: true,
        breaks: true,
        transformPastedText: true,
      }),
      EditHighlight,
    ],
    content: normalized,
    editorProps: {
      attributes: {
        // `tiptap-prose` drives the typography styles in globals.css.
        class:
          "tiptap-prose min-h-full max-w-none px-5 py-4 outline-none focus:outline-none",
      },
    },
    onUpdate: ({ editor }) => {
      onChange?.(getMarkdown(editor));
    },
    onSelectionUpdate: ({ editor }) => {
      refreshSelection(editor);
    },
  });

  /* Swap in fresh content when the source changes underneath us (opening a
     different doc, whirl streaming one in, or whirl revising it).
     emitUpdate stays off so this never loops back as an edit. */
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sweepNonce, setSweepNonce] = useState(0);
  /* What the editor holds. It's made with the first text it's given. */
  const shown = useRef({ text: normalized, revision });
  useEffect(() => {
    const before = shown.current;
    shown.current = { text: normalized, revision };
    if (!editor) return;
    if (before.text === normalized && before.revision === revision) {
      /* TipTap adds an empty last line on the first change of any kind, even a
         click. Added now, it isn't taken for an edit: nothing to save or undo. */
      const end = editor.state.doc.content.size;
      editor
        .chain()
        .setMeta("preventUpdate", true)
        .setMeta("addToHistory", false)
        .setTextSelection(end)
        .run();
      return;
    }
    const current = getMarkdown(editor);
    if (current === normalized) return;

    /* Figure out what changed *before* swapping content, to highlight it. */
    const inserted = highlightEdits ? insertedSpan(current, normalized) : "";
    editor.commands.setContent(normalized, { emitUpdate: false });

    /* Both frames are cancelled on re-run: `normalized` changes per
       streamed chunk, and uncancelled copies piled up — each one a forced
       layout read, a decoration pass, and a re-render on the same tick. */
    let tailFrame = 0;
    let flashFrame = 0;
    /* Follow the tail as a document streams in. */
    if (stickToBottom) {
      tailFrame = requestAnimationFrame(() => {
        const el = containerRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    }
    /* Paint the changed region; if we can't anchor it (pure deletion, or a
       block-level change we can't map), fall back to a soft full-surface
       sweep. */
    if (highlightEdits) {
      flashFrame = requestAnimationFrame(() => {
        const painted = inserted.trim()
          ? flashEditHighlight(editor, [inserted])
          : false;
        if (!painted) setSweepNonce((n) => n + 1);
        if (flashTimer.current) clearTimeout(flashTimer.current);
        flashTimer.current = setTimeout(() => clearEditHighlight(editor), 1600);
      });
    }
    return () => {
      cancelAnimationFrame(tailFrame);
      cancelAnimationFrame(flashFrame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, revision, editor]);

  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    },
    [],
  );

  useEffect(() => {
    /* Quietly (`false`): TipTap reports this switch as an edit otherwise, and
       the panel would save text nobody typed over the finished document. */
    editor?.setEditable(editable, false);
  }, [editable, editor]);

  useEffect(() => {
    onEditorReady?.(editor);
  }, [editor, onEditorReady]);

  const handleAddSelection = () => {
    if (!selection) return;
    onAddSelectionToChat?.(selection.text);
    setSelection(null);
    editor?.commands.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {editable && editor && (
        <div className="sticky top-0 z-10">
          <MarkdownToolbar editor={editor} />
        </div>
      )}
      {editable && editor && <TableMenu editor={editor} />}
      <div
        ref={containerRef}
        className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]"
      >
        {/* Cap the text column for readability — no effect in the narrow
            docked panel, keeps it from sprawling in fullscreen. */}
        <EditorContent
          editor={editor}
          className="mx-auto h-full w-full max-w-3xl"
        />

        {/* Edit couldn't be pinned to a region: a soft sweep so it registers. */}
        <AnimatePresence>
          {sweepNonce ? (
            <motion.div
              key={sweepNonce}
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 1, 0] }}
              exit={{ opacity: 0 }}
              transition={{
                duration: 1.1,
                ease: "easeOut",
                times: [0, 0.25, 1],
              }}
              className="pointer-events-none absolute inset-0 bg-gradient-to-b from-amber-300/20 via-amber-200/10 to-transparent dark:from-amber-300/10 dark:via-amber-200/[0.06]"
            />
          ) : null}
        </AnimatePresence>

        {/* Selection → "add to chat" affordance. */}
        <AnimatePresence>
          {selection && onAddSelectionToChat ? (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: selection.below ? -4 : 4, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: selection.below ? -4 : 4, scale: 0.96 }}
              transition={{ duration: 0.16, ease: [0.22, 0.61, 0.36, 1] }}
              style={{ top: selection.top, left: selection.left }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleAddSelection}
              className="raised absolute z-20 flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1.5 text-[12px]/4 font-medium shadow-md transition-colors duration-150 hover:bg-black/[0.03] dark:hover:bg-white/[0.05]"
            >
              <IconMessagePlus size={14} stroke={2} />
              Add to chat
            </motion.button>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
