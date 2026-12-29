import { useEffect, useRef } from "react";

import { revealInPane } from "@/lib/reveal";

/* How long the rest of a page may still be arriving. */
const SETTLING_MS = 4000;

/* Brings an element into view, and again each time the page around it grows:
   a card above can arrive late and push it off the screen. It stops the moment
   the person does anything, so it never fights their scrolling. */
function keepInView(element: HTMLElement): () => void {
  const watching = new AbortController();
  /* Also reports once as soon as it starts, which is the first reveal. */
  const sizes = new ResizeObserver(() => revealInPane(element));
  for (let node = element.parentElement; node; node = node.parentElement) {
    sizes.observe(node);
  }
  const stop = () => {
    watching.abort();
    sizes.disconnect();
    clearTimeout(timer);
  };
  const timer = setTimeout(stop, SETTLING_MS);
  for (const doing of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    window.addEventListener(doing, stop, {
      capture: true,
      passive: true,
      signal: watching.signal,
    });
  }
  return stop;
}

export function useKeepInView() {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return (element: HTMLElement) => {
    stop.current?.();
    stop.current = keepInView(element);
  };
}
