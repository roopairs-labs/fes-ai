/* One stack for every full-screen overlay (the mobile artifact panel: map,
   company profile, document). The stack owns the body scroll lock and makes
   everything but the top overlay inert, so two overlays that overlap while
   one animates out never fight: the lock is released only when the last one
   closes, in whatever order they unmount, and only the newest takes input.
   Toasts are the exception: they show over an overlay, so they work there.
   Closing an overlay only gives back. By then the top one may have opened a
   dialog, and that dialog has to stay usable. */

type InertNode = { inert: boolean; ariaLive?: string | null };

export type ModalDocument = {
  body: { style: { overflow: string }; children: ArrayLike<InertNode> | Iterable<InertNode> };
};

export type ModalStack = { push(element: InertNode): () => void };

export function createModalStack(doc: ModalDocument): ModalStack {
  const stack: InertNode[] = [];
  let savedOverflow: string | null = null;
  /* Nodes this stack made inert, so it never un-inerts something it didn't touch. */
  const madeInert = new Set<InertNode>();

  function apply(change: "opened" | "closed") {
    const top = stack.at(-1) ?? null;
    for (const node of Array.from(doc.body.children as ArrayLike<InertNode>)) {
      const shouldBeInert = top !== null && node !== top && !node.ariaLive;
      if (shouldBeInert && !node.inert && change === "opened") {
        node.inert = true;
        madeInert.add(node);
      } else if (!shouldBeInert && madeInert.has(node)) {
        node.inert = false;
        madeInert.delete(node);
      }
    }
    if (top && savedOverflow === null) {
      savedOverflow = doc.body.style.overflow;
      doc.body.style.overflow = "hidden";
    } else if (!top && savedOverflow !== null) {
      doc.body.style.overflow = savedOverflow;
      savedOverflow = null;
    }
  }

  return {
    push(element) {
      stack.push(element);
      apply("opened");
      let popped = false;
      return () => {
        if (popped) return;
        popped = true;
        const index = stack.indexOf(element);
        if (index >= 0) stack.splice(index, 1);
        if (madeInert.has(element)) {
          element.inert = false;
          madeInert.delete(element);
        }
        apply("closed");
      };
    },
  };
}

let shared: ModalStack | null = null;

/** The app's one stack, over the real document. */
export function modalStack(): ModalStack {
  shared ??= createModalStack(document as unknown as ModalDocument);
  return shared;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keep Tab inside `element` and move focus into it; returns the cleanup that restores focus. */
export function trapFocus(element: HTMLElement): () => void {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const focusables = () =>
    Array.from(element.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((node) => !node.closest("[inert]"));
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const list = focusables();
    if (list.length === 0) {
      event.preventDefault();
      element.focus();
      return;
    }
    const first = list[0]!;
    const last = list.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  element.addEventListener("keydown", onKey);
  if (!element.contains(document.activeElement)) (focusables()[0] ?? element).focus({ preventScroll: true });
  return () => {
    element.removeEventListener("keydown", onKey);
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  };
}
