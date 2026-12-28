/* Keyboard focus among the pins and bubbles. They come and go as the map
   zooms, so the focus is kept by company number and not by element. */

/** A pin or bubble that is on the map, with the list numbers it stands for,
 *  lowest first. */
export type Marked = { element: HTMLElement; numbers: number[] };

/** Put them in list order, so Tab follows the numbers. The one with the focus
 *  stays where it is, because moving it would drop the focus. */
export function putInListOrder(marked: Marked[]): void {
  const elements = [...marked].sort((a, b) => a.numbers[0] - b.numbers[0]).map(({ element }) => element);
  const inOrder = elements.every(
    (element, i) =>
      i === 0 || elements[i - 1].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  if (inOrder) return;
  const focused = elements.indexOf(document.activeElement as HTMLElement);
  elements.slice(0, Math.max(focused, 0)).forEach((element) => elements[focused].before(element));
  elements.slice(focused + 1).forEach((element) => element.parentElement?.append(element));
}

/** The pin or bubble that stands for the first of these companies that has one. */
export function markerFor(marked: Marked[], numbers: number[]): HTMLElement | undefined {
  return numbers.flatMap((number) => marked.filter((entry) => entry.numbers.includes(number)))[0]?.element;
}
