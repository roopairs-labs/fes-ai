import type { ReactNode } from "react";
import { CellSelection } from "@tiptap/pm/tables";
import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import type { TablerIcon } from "@tabler/icons-react";
import {
  IconColumnInsertLeft,
  IconColumnInsertRight,
  IconColumnRemove,
  IconRowInsertBottom,
  IconRowInsertTop,
  IconRowRemove,
  IconTableOff,
} from "@tabler/icons-react";

/**
 * A floating control strip for editing a table's structure. It surfaces only
 * while the selection sits inside a table (mirroring how TipTap bubble menus
 * work), with add/remove row + column actions and a delete. There is no
 * header-row toggle: a document is saved as Markdown, where a table always has
 * a header. Styling matches the editor's toolbar so it reads as part of the
 * same surface in both themes.
 */
export function TableMenu({ editor }: { editor: Editor }) {
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="tableMenu"
      // In front of the document, which covers a phone's screen at z-70. On a
      // desktop, behind any dialog.
      className="z-75 md:z-30"
      shouldShow={({ editor }) => editor.isEditable && editor.isActive("table")}
      // Portal to the body so the editor's scroll container can't clip the menu.
      appendTo={() => document.body}
      getReferencedVirtualElement={() => stripAnchor(editor)}
      options={{ placement: "top", offset: STRIP_GAP }}
    >
      <div className="flex items-center gap-0.5 rounded-lg border border-black/[0.08] bg-white p-1 shadow-md dark:border-white/[0.1] dark:bg-[#2a2a2a]">
        <Action
          icon={IconColumnInsertLeft}
          label="Add column before"
          onClick={() => editor.chain().focus().addColumnBefore().run()}
        />
        <Action
          icon={IconColumnInsertRight}
          label="Add column after"
          onClick={() => editor.chain().focus().addColumnAfter().run()}
        />
        <Action
          icon={IconColumnRemove}
          label="Delete column"
          onClick={() => editor.chain().focus().deleteColumn().run()}
        />
        <Divider />
        <Action
          icon={IconRowInsertTop}
          label="Add row above"
          onClick={() => editor.chain().focus().addRowBefore().run()}
        />
        <Action
          icon={IconRowInsertBottom}
          label="Add row below"
          onClick={() => editor.chain().focus().addRowAfter().run()}
        />
        <Action
          icon={IconRowRemove}
          label="Delete row"
          onClick={() => editor.chain().focus().deleteRow().run()}
        />
        <Divider />
        <Action
          icon={IconTableOff}
          label="Delete table"
          danger
          onClick={() => editor.chain().focus().deleteTable().run()}
        />
      </div>
    </BubbleMenu>
  );
}

const STRIP_GAP = 8;
/** The strip's height and its gap. */
const STRIP_SPACE = 38 + STRIP_GAP;

/** What the strip stands on. It stays off the document's toolbar, which is over
 *  the top of the page, and off what someone types: above the table, else below
 *  it, else by the cell once a long table runs past both ends of the page. With
 *  whole cells selected, it goes by the selection where it has the room. */
function stripAnchor({ state: { selection }, view }: Editor) {
  const { node } = view.domAtPos(selection.from);
  const cell = (node instanceof Element ? node : node.parentElement)?.closest("td, th");
  const table = cell?.closest("table");
  const page = view.dom.closest("[data-panel-scroll]");
  if (!cell || !table || !page) return null;
  const { top, bottom } = page.getBoundingClientRect();
  const fitsAbove = (element: Element) => element.getBoundingClientRect().top - top >= STRIP_SPACE;
  const wholeCells = selection instanceof CellSelection;
  if (fitsAbove(table)) return wholeCells ? null : table;
  if (bottom - table.getBoundingClientRect().bottom >= STRIP_SPACE) return hungUnder(table);
  if (wholeCells) return null;
  return fitsAbove(cell) ? cell : hungUnder(cell);
}

/** A line far enough under `element` that the strip, standing on it, hangs just
 *  below the element. */
function hungUnder(element: Element) {
  return {
    getBoundingClientRect: () => {
      const { left, bottom, width } = element.getBoundingClientRect();
      return new DOMRect(left, bottom + STRIP_SPACE + STRIP_GAP, width, 0);
    },
  };
}

function Action({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: TablerIcon;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  const Glyph = icon;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
        danger
          ? "text-red-500 hover:bg-red-500/10 dark:text-red-400"
          : "text-neutral-600 hover:bg-black/[0.05] dark:text-neutral-300 dark:hover:bg-white/[0.07]"
      }`}
    >
      <Glyph size={15} stroke={2} />
    </button>
  );
}

function Divider(): ReactNode {
  return (
    <span className="mx-0.5 h-4 w-px bg-black/[0.08] dark:bg-white/[0.1]" />
  );
}
