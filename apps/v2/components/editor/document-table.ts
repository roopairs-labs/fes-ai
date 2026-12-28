import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import type { Node } from "@tiptap/pm/model";
import { columnResizing, tableEditing, TableMap, TableView } from "@tiptap/pm/tables";
import { Extension } from "@tiptap/react";

/* How a table in a document is saved.

   A Markdown table has less room than the editor's: its first row is the
   header, each cell is one line, and nothing is merged. tiptap-markdown gives
   up on any other table and saves the word "[table]" over it. This writes
   every table, and keeps every word in it. What Markdown can't hold goes: a
   header row that is off, headings down the side, merged cells. */

/** The parts of the Markdown writer used here. The package ships no types. */
type Writer = {
  out: string;
  delim: string;
  closed: Node | null;
  /** Where bold, italic and the like start and end in `out`. */
  inlines: unknown[];
  write(text?: string): void;
  ensureNewLine(): void;
  closeBlock(node: Node): void;
  render(node: Node, parent: Node, index: number): void;
};

const LINE_BREAK = "<br>";
const RULES: Record<string, string> = { left: ":---", center: ":---:", right: "---:" };

/** The cells row by row. A merged cell is in its first place, and null in the rest. */
function rowsOf(table: Node): (Node | null)[][] {
  const { width, height, map } = TableMap.get(table);
  /* The map says 0 where a row is short of cells. */
  const seen = new Set([0]);
  const cellAt = (position: number) => {
    if (seen.has(position)) return null;
    seen.add(position);
    return table.nodeAt(position);
  };
  return Array.from({ length: height }, (_, row) =>
    map.slice(row * width, (row + 1) * width).map(cellAt),
  );
}

/** The Markdown for one node, kept out of the document. The space stands for
 *  what comes before it in the row. */
function written(state: Writer, node: Node, parent: Node, index: number): string {
  const { out, delim, inlines } = state;
  Object.assign(state, { out: " ", delim: "", inlines: [] });
  state.render(node, parent, index);
  const text = state.out.slice(1);
  Object.assign(state, { out, delim, inlines, closed: null });
  return text;
}

/** The lines of a paragraph, a heading or a code block, each as a paragraph. */
function splitAtBreaks(block: Node): Node[] {
  const { schema, name } = block.type;
  const { paragraph } = schema.nodes;
  if (name === "codeBlock") {
    const code = [schema.marks.code.create()];
    return block.textContent
      .split("\n")
      .map((line) => paragraph.create(null, line ? schema.text(line, code) : null));
  }
  const lines: Node[] = [];
  let start = 0;
  const endLine = (end: number) => lines.push(paragraph.create(null, block.content.cut(start, end)));
  block.forEach((child, offset) => {
    if (child.type.name !== "hardBreak") return;
    endLine(offset);
    start = offset + child.nodeSize;
  });
  endLine(block.content.size);
  return lines;
}

/** Everything in a node, as lines of Markdown. */
function linesOf(state: Writer, node: Node): string[] {
  const { name } = node.type;
  if (node.isTextblock) {
    return splitAtBreaks(node).map((line, index) => written(state, line, node, index));
  }
  const lines: string[] = [];
  let afterImage = false;
  node.forEach((child, _offset, index) => {
    const isImage = child.type.name === "image";
    const [first = "", ...rest] = child.isLeaf
      ? [written(state, child, node, index)]
      : linesOf(state, child);
    const marker =
      name === "bulletList" ? "- " : name === "orderedList" ? `${node.attrs.start + index}. ` : "";
    /* An image is read back on a line of its own, so it needs no break. */
    const before = isImage || afterImage ? lines.pop() : undefined;
    lines.push(before === undefined ? marker + first : `${before} ${marker}${first}`, ...rest);
    afterImage = isImage;
  });
  return lines;
}

function cellText(state: Writer, cell: Node | null): string {
  if (!cell) return "";
  return linesOf(state, cell)
    .map((line) => line.replace(/\s*\n\s*/g, " ").trim())
    .join(LINE_BREAK)
    .replace(/^(<br>)+|(<br>)+$/g, "")
    .replace(/\|/g, "\\|");
}

/** A Markdown column has one alignment: its header's here, or else the one that
 *  most of its cells have. */
function ruleFor([header, ...cells]: (Node | null)[]): string {
  const most = Object.keys(RULES).find(
    (align) => cells.filter((cell) => cell?.attrs.align === align).length * 2 > cells.length,
  );
  return RULES[header?.attrs.align ?? most] ?? "---";
}

function writeTable(state: Writer, table: Node) {
  const rows = rowsOf(table);
  const rules = rows[0].map((_, column) => ruleFor(rows.map((row) => row[column])));
  rows.forEach((row, index) => {
    state.write("| ");
    state.write(`${row.map((cell) => cellText(state, cell)).join(" | ")} |`);
    state.ensureNewLine();
    if (index > 0) return;
    state.write(`| ${rules.join(" | ")} |`);
    state.ensureNewLine();
  });
  state.closeBlock(table);
}

/** The parts of the Markdown parser used here. */
type Token = { type: string; content: string; children: Token[] | null };
type Parsed = { tokens: Token[]; Token: new (type: string, tag: string, nesting: number) => Token };
type MarkdownIt = {
  core: { ruler: { after(name: string, rule: string, read: (parsed: Parsed) => void): void } };
};

/** `<br>` in a cell is a line break. The editor reads no other HTML. */
function readLineBreaks({ tokens, Token }: Parsed) {
  tokens.forEach(({ type }, index) => {
    if (type !== "th_open" && type !== "td_open") return;
    const cell = tokens[index + 1];
    cell.children = (cell.children ?? []).flatMap((part) => {
      if (part.type !== "text") return part;
      return part.content.split(/<br\s*\/?>/i).flatMap((content, line) => {
        const text = Object.assign(new Token("text", "", 0), { content });
        return line === 0 ? text : [new Token("hardbreak", "br", 0), text];
      });
    });
  });
}

/** The parser is set up again before every parse, and once is enough. */
const taught = new WeakSet<MarkdownIt>();

/* Room for a long word in every column nobody has dragged: a table with more
   columns than fit scrolls sideways. This is only for the screen. TipTap's own
   `cellMinWidth` would also go into the Word and PDF files, where the table has
   to fit the page, and would stop a column from being dragged narrower. */
const COLUMN_WIDTH = 116;

const DocumentTable = Table.extend({
  addNodeView() {
    return ({ node }) => new TableView(node, COLUMN_WIDTH);
  },
  addProseMirrorPlugins() {
    return [columnResizing({ defaultCellMinWidth: COLUMN_WIDTH, View: null }), tableEditing()];
  },
  addStorage() {
    return {
      markdown: {
        serialize: writeTable,
        parse: {
          setup(markdownIt: MarkdownIt) {
            if (taught.has(markdownIt)) return;
            taught.add(markdownIt);
            markdownIt.core.ruler.after("inline", "cell_line_breaks", readLineBreaks);
          },
        },
      },
    };
  },
});

/* TipTap takes a pasted cell's colspan and rowspan as they are written, and
   with "100%", "" or 0 its table map leaves cells out. So these are read the
   way the browser reads them, and never reach past the table. */
const spans = {
  colspan: {
    default: 1,
    parseHTML: (cell: HTMLTableCellElement) => {
      if (cell.colSpan === 1) return 1;
      const rows = Array.from(cell.closest("table")?.rows ?? []);
      return Math.min(cell.colSpan, Math.max(1, ...rows.map((row) => row.cells.length)));
    },
  },
  rowspan: {
    default: 1,
    /* 0 means every row below. */
    parseHTML: (cell: HTMLTableCellElement) => {
      const rows = cell.closest("table")?.rows.length ?? 1;
      return Math.min(cell.rowSpan || rows, rows);
    },
  },
};

/** Tables in the document editor. */
export const DocumentTables = Extension.create({
  name: "documentTables",
  addExtensions() {
    const [cell, header] = [TableCell, TableHeader].map((type) =>
      type.extend({
        addAttributes() {
          return { ...this.parent?.(), ...spans };
        },
      }),
    );
    return [DocumentTable, TableRow, cell, header];
  },
});
