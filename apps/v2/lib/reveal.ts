const GAP = 24;

function scrollPaneOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/* Scroll the pane an element sits in just far enough to show all of it, or
   as much as fits with its top still in view. Not scrollIntoView: that may
   scroll every ancestor, and the panes here sit in a page that slides
   sideways, which would stay knocked off its mark. */
export function revealInPane(element: HTMLElement) {
  const pane = scrollPaneOf(element);
  if (!pane) return;
  const box = element.getBoundingClientRect();
  const view = pane.getBoundingClientRect();
  const hidden = box.bottom + GAP - view.bottom;
  if (hidden <= 0) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scroll = () =>
    pane.scrollBy({
      top: Math.min(hidden, box.top - view.top),
      behavior: reduced ? "auto" : "smooth",
    });
  /* After the next paint. Until then, Safari 26.5 scrolls smoothly only as far
     as the pane went before the element was added. */
  requestAnimationFrame(() => requestAnimationFrame(scroll));
}
