import { changesBetween, wordsOf } from "@whirl/backend/convex/inference/textMerge";

import type { Surface } from "@/lib/document-sync";

/** Where a place in `before` is in `after`. */
function placeIn(before: string, after: string): (place: number) => number {
  const words = wordsOf(before);
  const starts = [0];
  for (const word of words) starts.push(starts[starts.length - 1] + word.length);
  const changes = changesBetween(words, wordsOf(after)).map(({ from, to, put }) => ({
    from: starts[from],
    to: starts[to],
    size: put.join("").length,
  }));
  return (place) => {
    let moved = place;
    for (const { from, to, size } of changes) {
      if (to <= place && from < place) moved += size - (to - from);
      else if (from < place) moved += Math.min(size, place - from) - (place - from);
    }
    return moved;
  };
}

/** Lets a code file's newer text into its box while someone types in it. */
export function codeSurface(
  box: HTMLTextAreaElement,
  { isComposing, onShow }: { isComposing: () => boolean; onShow: (text: string) => void },
): Surface {
  /* A text box has no other line breaks. */
  const normalize = (text: string) => text.replace(/\r\n?/g, "\n");
  return {
    isCode: true,
    isComposing,
    normalize,
    replace(newer) {
      const text = normalize(newer);
      if (text === box.value) return text;
      const { selectionStart, selectionEnd, scrollTop, scrollLeft } = box;
      const place = placeIn(box.value, text);
      const [start, end] = [place(selectionStart), place(selectionEnd)];
      box.value = text;
      /* Safari would move the focus here. */
      if (document.activeElement === box) box.setSelectionRange(start, end);
      box.scrollTo(scrollLeft, scrollTop);
      onShow(text);
      return text;
    },
  };
}
