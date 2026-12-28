import { Fragment, type Node as ProseNode, type NodeType } from "@tiptap/pm/model";
import { Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { StepMap } from "@tiptap/pm/transform";
import { changesBetween, wordsOf } from "@whirl/backend/convex/inference/textMerge";

/* Turns one document into another by changing only what differs. The caret,
   the scroll place and the undo history all belong to the rest of it. */

type Replacement = { from: number; to: number; content: Fragment };
/** A paragraph that became a heading, or a list that starts at another number. */
type Retype = { at: number; type: NodeType; attrs: ProseNode["attrs"] };
type Difference = Replacement | Retype;

export type Range = { from: number; to: number };

/** A paragraph as words, so two edits in it stay two edits. */
function inlineTokens(node: ProseNode) {
  const tokens: string[] = [];
  const ends = [0];
  const add = (token: string, size: number) => {
    tokens.push(token);
    ends.push(ends[ends.length - 1] + size);
  };
  node.forEach((child) => {
    if (!child.isText) return add(JSON.stringify(child), child.nodeSize);
    const marks = JSON.stringify(child.marks);
    for (const word of wordsOf(child.text ?? "")) add(`${marks}${word}`, word.length);
  });
  return { tokens, ends };
}

const isAlike = (one: ProseNode, other: ProseNode) =>
  !one.isLeaf &&
  !other.isLeaf &&
  (one.type === other.type || (one.isTextblock && other.isTextblock && !one.type.spec.code && !other.type.spec.code));

/** What turns the inside of `before`, which starts at `start`, into that of `after`. */
function differencesIn(before: ProseNode, after: ProseNode, start: number): Difference[] {
  if (before.isTextblock) {
    const [old, next] = [inlineTokens(before), inlineTokens(after)];
    let shift = 0;
    return changesBetween(old.tokens, next.tokens).map(({ from, to, put }) => {
      const at = from + shift;
      shift += put.length - (to - from);
      return {
        from: start + old.ends[from],
        to: start + old.ends[to],
        content: after.content.cut(next.ends[at], next.ends[at + put.length]),
      };
    });
  }

  return blockDifferences(before, after, start);
}

/** Which of the new blocks is this old one, changed: the one with most of its words. */
function findChanged(old: ProseNode, added: ProseNode[]): number {
  const words = new Set(wordsOf(old.textContent).filter((word) => word.trim()));
  let [best, most] = [-1, 0];
  added.forEach((node, index) => {
    if (!isAlike(old, node)) return;
    const shared = new Set(wordsOf(node.textContent).filter((word) => words.has(word))).size;
    if (shared > most) [best, most] = [index, shared];
  });
  return best;
}

function blockDifferences(before: ProseNode, after: ProseNode, start: number): Difference[] {
  const keys = (node: ProseNode) => node.children.map((child) => JSON.stringify(child));
  const starts = [start];
  before.forEach((child) => starts.push(starts[starts.length - 1] + child.nodeSize));
  let shift = 0;
  return changesBetween(keys(before), keys(after)).flatMap(({ from, to, put }) => {
    const added = after.children.slice(from + shift, from + shift + put.length);
    shift += put.length - (to - from);
    const differences: Difference[] = [];
    let pending = from;
    const replaceUpTo = (index: number, blocks: ProseNode[]) => {
      if (pending < index || blocks.length > 0) {
        differences.push({ from: starts[pending], to: starts[index], content: Fragment.from(blocks) });
      }
    };
    for (let index = from; index < to; index += 1) {
      const old = before.child(index);
      const found = findChanged(old, added);
      if (found < 0) continue;
      replaceUpTo(index, added.splice(0, found));
      const next = added.shift()!;
      const at = starts[index];
      if (!old.hasMarkup(next.type, next.attrs)) differences.push({ at, type: next.type, attrs: next.attrs });
      differences.push(...differencesIn(old, next, at + 1));
      pending = index + 1;
    }
    replaceUpTo(to, added);
    return differences;
  });
}

const isReplacement = (difference: Difference): difference is Replacement => "content" in difference;

/** The caret, found again by the words before it. For when the lines around it
 *  were rebuilt, such as into a list. */
function findCaret(before: EditorState, after: ProseNode): Selection | null {
  const { parent, parentOffset } = before.selection.$head;
  const words = parent.textBetween(0, parentOffset, undefined, " ").trimEnd();
  if (!words) return null;
  let found: Selection | null = null;
  after.descendants((node, at) => {
    if (found || !node.isTextblock) return !found;
    const index = node.textBetween(0, node.content.size, undefined, " ").indexOf(words);
    if (index >= 0) found = TextSelection.create(after, at + 1 + index + words.length);
    return false;
  });
  return found;
}

/**
 * Changes the document in `state` the way `written` became `wanted`.
 *
 * `written` is that document after saving and opening it again, which drops
 * what Markdown can't hold: the space someone has just typed, or an empty line
 * they are about to fill. Those stay. Null when the parts don't fit together.
 */
export function changeDocument(
  state: EditorState,
  written: ProseNode,
  wanted: ProseNode,
): { transaction: Transaction; changed: Range[] } | null {
  const unwritten = new StepMap(
    differencesIn(written, state.doc, 0)
      .filter(isReplacement)
      .flatMap(({ from, to, content }) => [from, to - from, content.size]),
  );
  const transaction = state.tr;
  try {
    for (const difference of differencesIn(written, wanted, 0).reverse()) {
      if (isReplacement(difference)) {
        const { from, to, content } = difference;
        const start = unwritten.map(from, from === to ? -1 : 1);
        transaction.replaceWith(start, Math.max(start, unwritten.map(to, -1)), content);
      } else {
        transaction.setNodeMarkup(unwritten.map(difference.at), difference.type, difference.attrs);
      }
    }
  } catch {
    return null;
  }

  const { $head } = state.selection;
  if (transaction.mapping.mapResult($head.pos).deletedAcross) {
    const caret = findCaret(state, transaction.doc);
    if (caret) transaction.setSelection(caret);
  }

  const changed: Range[] = [];
  transaction.mapping.maps.forEach((map, index) => {
    const later = transaction.mapping.slice(index + 1);
    map.forEach((_from, _to, from, to) => {
      const range = { from: later.map(from, 1), to: later.map(to, -1) };
      if (range.to > range.from) changed.push(range);
    });
  });
  return { transaction, changed: changed.sort((one, other) => one.from - other.from) };
}

/** The whole document, for when changing it in parts isn't possible. */
export function replaceDocument(state: EditorState, wanted: ProseNode): Transaction {
  const transaction = state.tr.replaceWith(0, state.doc.content.size, wanted.content);
  const caret = findCaret(state, transaction.doc);
  return transaction.setSelection(
    caret ?? Selection.near(transaction.doc.resolve(Math.min(state.selection.head, transaction.doc.content.size))),
  );
}
