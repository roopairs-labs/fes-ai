"use client";

import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { IconRefresh, IconTrashFilled } from "@tabler/icons-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";

import { pinRasterPath } from "@/lib/motion";
import { holdToastsWhile, useToasts, type Toast } from "@/lib/toasts";
import { Button } from "@/components/ui/button";

function ToastCard({ toast }: { toast: Toast }) {
  const isPresent = useIsPresent();

  return (
    <motion.div
      layout
      role="group"
      aria-label={toast.message}
      tabIndex={isPresent ? -1 : undefined}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      transformTemplate={pinRasterPath}
      className="raised pointer-events-auto flex w-[min(20rem,calc(100vw-2rem))] items-center gap-2.5 rounded-xl bg-popover py-2 pr-2 pl-3 text-popover-foreground ring-1 ring-border"
    >
      {toast.kind === "delete" && (
        <IconTrashFilled size={15} className="shrink-0 text-muted-foreground" />
      )}
      {toast.kind === "update" && (
        <IconRefresh size={15} className="shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1 text-sm break-words">{toast.message}</span>
      {toast.action && (
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 font-semibold"
          /* Only the button: a card that let clicks through would put the
             second half of a double-click on whatever it covers. */
          inert={!isPresent}
          onClick={toast.action.onAction}
        >
          {toast.action.label}
        </Button>
      )}
    </motion.div>
  );
}

/* Orca stays silent on a message that matches the last one it read. A no-break
   space at the end of every second toast keeps two in a row from matching. */
const unlikeTheLast = (toast: Toast) =>
  toast.id % 2 ? toast : { ...toast, message: `${toast.message}\u00a0` };

const neverChanges = () => () => {};

/* Blurs first, so that focus leaves the toast even with nowhere to go back to. */
function goBack(cameFrom: RefObject<HTMLElement | null>) {
  (document.activeElement as HTMLElement | null)?.blur();
  cameFrom.current?.focus();
  cameFrom.current = null;
}

/* Fixed viewport for app toasts (delete + undo lives here). Mounted once
   in the shell; newest toast lands at the bottom. It clears the message box,
   and on a phone the tab bar under it and an open keyboard.

   The region is there before any toast is, because a screen reader only reads
   what is added to one it knows. It is on the body and has `aria-live`, which
   is how Base UI's dialogs and lib/modal-stack.ts know to leave it in reach
   when they shut off everything else. */
export function Toaster() {
  const toasts = useToasts();
  const hasBody = useSyncExternalStore(neverChanges, () => true, () => false);
  const region = useRef<HTMLElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);

  useEffect(
    () =>
      holdToastsWhile(() => {
        /* A touch screen leaves `:hover` on what was tapped until the next tap. */
        const held = window.matchMedia("(hover: hover)").matches
          ? ":hover, :focus-visible"
          : ":focus-visible";
        return !!region.current?.querySelector(held);
      }),
    [],
  );

  /* F6 goes to the newest toast and back, the key Base UI's own toasts use.
     Tab has to cross every chat in the sidebar first. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F6" || !region.current) return;
      const stops = region.current.querySelectorAll<HTMLElement>(
        "[tabindex='-1'], button:not([inert])",
      );
      if (stops.length === 0) return;
      event.preventDefault();
      if (region.current.contains(document.activeElement)) {
        goBack(cameFrom);
      } else {
        stops[stops.length - 1].focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!hasBody) return null;

  return createPortal(
    <section
      ref={region}
      aria-label="Notifications"
      aria-live="polite"
      onFocus={({ currentTarget, relatedTarget }) => {
        if (relatedTarget && !currentTarget.contains(relatedTarget)) {
          cameFrom.current = relatedTarget as HTMLElement;
        }
      }}
      /* A pressed button takes its toast away, and the focus with it. */
      onClick={({ currentTarget, target }) => {
        if (
          (target as Element).closest("button") &&
          currentTarget.contains(document.activeElement)
        ) {
          goBack(cameFrom);
        }
      }}
      className="pointer-events-none fixed right-4 bottom-[calc(9rem+env(safe-area-inset-bottom)+var(--keyboard,0px))] z-80 flex flex-col items-end gap-2 md:bottom-[calc(5.5rem+var(--keyboard,0px))] coarse:[--keyboard:var(--keyboard-inset,0px)]"
    >
      <AnimatePresence mode="popLayout">
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={unlikeTheLast(toast)} />
        ))}
      </AnimatePresence>
    </section>,
    document.body,
  );
}
