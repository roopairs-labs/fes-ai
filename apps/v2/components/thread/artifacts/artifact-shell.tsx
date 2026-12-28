"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { motion, useIsPresent, useReducedMotion } from "motion/react";
import {
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize2,
  IconCircleCheckFilled,
  IconLink,
  IconX,
} from "@tabler/icons-react";

import { toggleArtifactFullscreen, useArtifactPanel } from "@/lib/artifact-panel";
import { modalStack, trapFocus } from "@/lib/modal-stack";
import { overlayOpen } from "@/lib/open-overlay";
import {
  DOCUMENT_PANEL_DEFAULT_WIDTH,
  clampDocumentPanelWidth,
  persistDocumentPanelWidth,
  readDocumentPanelWidth,
  snapDocumentPanelWidth,
} from "@/lib/document-panel";
import { isFocusOutside, usePanelCoversChat, usePanelRowWidth, widestBesideChat } from "@/lib/panel-room";
import { showToast } from "@/lib/toasts";
import { cn } from "@/lib/utils";

/* The right-hand artifact panel shell, shared by the document and HTML
   panels (only one is ever open at a time). On desktop it's a
   drag-to-resize pane that squeezes the chat aside and can morph to
   fullscreen, or takes the chat's place where the two don't fit side by side
   (lib/panel-room.ts); on mobile it's a full-screen overlay. Both panels
   share one persisted width. Only width and layout ever animate — never
   transforms or opacity around the pane — so the sandboxed iframes inside
   can't hit Chromium's frozen-iframe compositing bug (see
   html-frame-view.tsx). */

type ShellProps = {
  /** What a screen reader calls the panel. */
  label: string;
  onClose: () => void;
  /** Desktop: fill the content area (chat hidden). Ignored by the overlay. */
  fullscreen?: boolean;
  children: ReactNode;
};

/* A document's text marks every Escape as used, whether or not it did anything
   with it. A text box inside the document, such as a formula's, only its own. */
const usedByTextBox = ({ defaultPrevented, target }: KeyboardEvent) =>
  defaultPrevented && !(target instanceof HTMLElement && target.isContentEditable);

/* Escape closes the panel, unless something in front of it takes the key: a
   menu, a dialog, or a text box that has its own use for it. The listener stays
   put while the panel is up, so it runs before the one of anything opened
   later, while that is still on the page. A panel that is itself a dialog
   passes its ref, and sits still once another one covers it. */
function useEscapeToClose(
  onClose: () => void,
  panelRef?: RefObject<HTMLElement | null>,
) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      const panel = panelRef?.current;
      if (usedByTextBox(event) || panel?.closest("[inert]")) return;
      if (overlayOpen(panel)) return;
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panelRef]);
}

const GLIDE = {
  type: "tween",
  duration: 0.32,
  ease: [0.32, 0.72, 0, 1],
} as const;
const AT_ONCE = { duration: 0 };

/** Desktop: an inline, drag-to-resize pane that shares the row with the chat,
 *  or covers the chat where the two don't fit. */
export function EmbeddedPanel({
  label,
  onClose,
  fullscreen = false,
  children,
}: ShellProps) {
  /** What the person asked for. The row may have less to give. */
  const [width, setWidth] = useState(readDocumentPanelWidth);
  const [isResizing, setIsResizing] = useState(false);
  const reduceMotion = useReducedMotion();
  /* The pane fills the whole row in fullscreen and while it covers the chat.
     Animating to a real px width (rather than a transform) makes the pane
     reflow as it morphs. */
  const rowWidth = usePanelRowWidth();
  const widest = widestBesideChat(rowWidth);
  const covers = widest === null;
  const paneWidth = covers ? rowWidth : Math.min(width, widest);

  /* When the window or the sidebar changes size, the pane goes along at once.
     If it glided, it would trail behind and squeeze the chat. */
  const [last, setLast] = useState({ rowWidth, width, fullscreen, glides: true });
  if (last.rowWidth !== rowWidth || last.width !== width || last.fullscreen !== fullscreen) {
    setLast({ rowWidth, width, fullscreen, glides: last.rowWidth === rowWidth });
  }
  const transition = isResizing || !last.glides ? AT_ONCE : GLIDE;

  /* Over the chat, a pane that another one replaces stays put while the new
     one opens across it, so the chat doesn't flash up between the two. */
  const isPresent = useIsPresent();
  const { target } = useArtifactPanel();
  const isReplaced = !isPresent && target !== null;

  /* The button that opened the panel is out of reach under it, so the focus
     moves to the part that scrolls, where Page Down works at once. It can be
     focused only until someone clicks or moves on: a click on plain text would
     bring the focus back to it, and the browser then scrolls nothing else. */
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const aside = asideRef.current;
    if (!covers || !aside || aside.contains(document.activeElement)) return;
    if (isFocusOutside(aside.parentElement)) return;
    const target = aside.querySelector<HTMLElement>("[data-panel-scroll]") ?? aside;
    const release = () => target.removeAttribute("tabindex");
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.addEventListener("pointerdown", release);
    target.addEventListener("blur", release);
    return () => {
      target.removeEventListener("pointerdown", release);
      target.removeEventListener("blur", release);
      release();
    };
  }, [covers]);

  /* The pane overlays the content region while fullscreen — and must stay
     an overlay through the *exit* morph too, only re-docking once the
     width has animated all the way back. */
  const [overlay, setOverlay] = useState(false);
  useEffect(() => {
    if (fullscreen) setOverlay(true);
  }, [fullscreen]);

  const resizeStartRef = useRef<{ x: number; width: number } | null>(null);
  /* Teardown for an in-flight resize drag (global listeners + hijacked
     body styles), held in a ref so unmounting mid-drag can run it. */
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => resizeCleanupRef.current?.(), []);

  useEscapeToClose(onClose);

  /* Drag the left edge: pulling left (smaller clientX) widens the panel. */
  const onResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      if (widest === null) return;
      const clamp = (next: number) => Math.min(widest, clampDocumentPanelWidth(next));
      resizeStartRef.current = { x: event.clientX, width: paneWidth };
      setIsResizing(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (ev: PointerEvent) => {
        const start = resizeStartRef.current;
        if (!start) return;
        setWidth(clamp(start.width + (start.x - ev.clientX)));
      };

      const cleanup = () => {
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onEnd);
        document.removeEventListener("pointercancel", onEnd);
        resizeCleanupRef.current = null;
      };

      const onEnd = (ev: PointerEvent) => {
        const start = resizeStartRef.current;
        resizeStartRef.current = null;
        setIsResizing(false);
        cleanup();
        if (start && start.x !== ev.clientX) {
          const next = snapDocumentPanelWidth(
            clamp(start.width + (start.x - ev.clientX)),
          );
          setWidth(next);
          persistDocumentPanelWidth(next);
        }
      };

      resizeCleanupRef.current = cleanup;
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    },
    [paneWidth, widest],
  );

  const onResizeDoubleClick = useCallback(() => {
    setWidth(DOCUMENT_PANEL_DEFAULT_WIDTH);
    persistDocumentPanelWidth(DOCUMENT_PANEL_DEFAULT_WIDTH);
  }, []);

  const morphing = overlay && !covers;

  return (
    <motion.aside
      ref={asideRef}
      aria-label={label}
      /* Without the slide, a pane that starts at nothing lets the chat fill
         the row for one frame whenever it takes over from another pane. */
      initial={reduceMotion ? false : { width: 0 }}
      animate={{ width: paneWidth }}
      exit={{ width: 0, transition: GLIDE }}
      transition={transition}
      /* Holds from the first frame. The width above arrives one later. */
      style={covers ? undefined : { maxWidth: widest }}
      /* The aside is a flex item with a z-index, so IT is the stacking
         context — the inner pane's z-30 never escapes it. While overlaying
         (fullscreen, or over the chat) it must outrank the chat column's
         composer dock (z-10) and the transcript's reveal layer (z-2), or the
         thread paints straight through the pane. Beside the chat the pane
         rides on the edge between the two, and slides in and out with it.
         Over the chat it is out of the row, so the chat underneath keeps its
         width and its place. Its edge then moves across content that is
         already in place, and it clips without being a scroll box. Otherwise a
         Tab press in the first moments would scroll the whole page sideways. */
      className={cn(
        "hidden h-full shrink-0 outline-none",
        covers ? "absolute inset-y-0 z-20 border-l border-border md:flex" : "md:block",
        covers && (isReplaced ? "left-0 justify-start" : "right-0 justify-end overflow-clip"),
        !covers && (overlay ? "z-20" : "relative z-0"),
      )}
    >
      <motion.div
        initial={covers ? false : undefined}
        animate={{ width: fullscreen ? rowWidth : paneWidth }}
        transition={transition}
        onAnimationComplete={() => {
          if (!fullscreen) setOverlay(false);
        }}
        className={cn(
          "flex shrink-0 flex-col overflow-hidden bg-surface",
          !covers && "border-l border-border",
          morphing ? "absolute inset-y-0 right-0" : "relative h-full",
        )}
      >
        {!overlay && !covers && (
          <button
            type="button"
            aria-label="Resize panel"
            title="Drag to resize. Double-click for default width."
            onPointerDown={onResizePointerDown}
            onDoubleClick={onResizeDoubleClick}
            className="group absolute inset-y-0 left-0 z-20 flex w-2.5 cursor-col-resize touch-none items-center justify-center"
          >
            <span className="h-10 w-[3px] rounded-full bg-black/[0.08] transition-colors duration-150 group-hover:bg-black/20 dark:bg-white/[0.12] dark:group-hover:bg-white/30" />
          </button>
        )}
        {children}
      </motion.div>
    </motion.aside>
  );
}

/** Mobile: a full-screen overlay that slides up over the chat. */
export function OverlayPanel({ label, onClose, children }: ShellProps) {
  /* Portaled into its own body-level host, so the shared modal stack
     (lib/modal-stack.ts) can make the chat and any overlay still animating
     out inert, own the scroll lock, and keep focus inside the top one. */
  const [host] = useState<HTMLDivElement | null>(() => {
    if (typeof document === "undefined") return null;
    const element = document.createElement("div");
    element.className = "contents";
    return element;
  });

  useEffect(() => {
    if (!host) return;
    document.body.append(host);
    const pop = modalStack().push(host);
    return () => {
      pop();
      host.remove();
    };
  }, [host]);

  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = panelRef.current;
    if (!host || !panel) return;
    return trapFocus(panel);
  }, [host]);
  useEscapeToClose(onClose, panelRef);

  if (!host) return null;

  return createPortal(
    <motion.div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      initial={{ y: "100%" }}
      animate={{ y: 0 }}
      exit={{ y: "100%" }}
      transition={{ type: "spring", stiffness: 360, damping: 36 }}
      className="fixed inset-0 z-70 flex flex-col bg-surface outline-none"
    >
      {children}
    </motion.div>,
    host,
  );
}

export function useMinMd() {
  const [minMd, setMinMd] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 768px)").matches
      : false,
  );
  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const onChange = () => setMinMd(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return minMd;
}

/** Picks the right shell for the viewport. */
export function useArtifactShell() {
  const minMd = useMinMd();
  return minMd ? EmbeddedPanel : OverlayPanel;
}

/**
 * Desktop-only toggle that expands the panel to fill the content area
 * (hiding the chat) and back. Gone where the panel covers the chat anyway.
 */
export function FullscreenToggle({ fullscreen }: { fullscreen: boolean }) {
  const covers = usePanelCoversChat();
  if (covers) return null;
  const Glyph = fullscreen ? IconArrowsDiagonalMinimize2 : IconArrowsDiagonal;
  return (
    <button
      type="button"
      aria-label={fullscreen ? "Exit fullscreen (show chat)" : "Fullscreen"}
      title={fullscreen ? "Show chat" : "Fullscreen"}
      onClick={toggleArtifactFullscreen}
      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
    >
      <Glyph size={15} stroke={2} />
    </button>
  );
}

/**
 * A header button that copies an artifact's public share link — used by
 * both panels (documents and HTML pages). Flashes a check on success.
 */
export function CopyLinkButton({ url, label }: { url: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      showToast("Couldn't copy the link.");
    }
  };

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={copyLink}
      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
    >
      {copied ? (
        <IconCircleCheckFilled size={15} className="text-emerald-500" />
      ) : (
        <IconLink size={15} stroke={2} />
      )}
    </button>
  );
}

/** The shared header close button. */
export function CloseButton({
  onClose,
  label = "Close",
}: {
  onClose: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClose}
      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
    >
      <IconX size={13} stroke={2.5} />
    </button>
  );
}
