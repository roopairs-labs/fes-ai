"use client";

import { useId, useRef } from "react";
import { IconChevronDown } from "@tabler/icons-react";
import {
  AnimatePresence,
  frame,
  motion,
  useReducedMotion,
} from "motion/react";

import { EASE_OUT } from "@/lib/motion";
import { revealInPane } from "@/lib/reveal";
import { cn } from "@/lib/utils";

const PANEL = {
  closed: { height: 0, opacity: 0 },
  open: { height: "auto", opacity: 1 },
};

/* A card that starts as one row and opens to show the rest, for the things
   most people never need. The row says what's inside, so nobody has to open
   it to find out. While it's closed its contents aren't rendered: nothing in
   there can take focus or ask the server for anything. */
export function Disclosure({
  title,
  description,
  open,
  onOpenChange,
  onOpened,
  children,
}: {
  title: string;
  description: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs once the contents are fully open, however that came about. */
  onOpened?: () => void;
  children: React.ReactNode;
}) {
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  /* A click on the row scrolls to what it opened. Opening for any other
     reason leaves the page where the reader had it. */
  const clicked = useRef(false);
  const reduceMotion = useReducedMotion();

  const finishOpening = () => {
    if (clicked.current && panelRef.current) revealInPane(panelRef.current);
    clicked.current = false;
    onOpened?.();
  };

  return (
    <section className="rounded-lg border border-border">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => {
            clicked.current = !open;
            onOpenChange(!open);
          }}
          className="group/disclosure flex w-full cursor-pointer items-center gap-3 rounded-lg p-4 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{title}</span>
            <span className="mt-0.5 block text-[13px]/[18px] text-muted-foreground">
              {description}
            </span>
          </span>
          <IconChevronDown
            size={16}
            className={cn(
              "shrink-0 text-muted-foreground transition-[rotate,color] duration-150 group-hover/disclosure:text-foreground",
              open && "rotate-180",
            )}
          />
        </button>
      </h2>
      <AnimatePresence>
        {open && (
          <motion.div
            ref={panelRef}
            id={panelId}
            variants={PANEL}
            initial="closed"
            animate="open"
            exit="closed"
            transition={{ duration: reduceMotion ? 0 : 0.2, ease: EASE_OUT }}
            /* After the frame is painted, not before: with reduced motion the
               panel is told it's open while it still has no height. */
            onAnimationComplete={(pose) => {
              if (pose === "open") frame.postRender(finishOpening);
            }}
            className="overflow-hidden"
          >
            <div className="border-t border-border">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
