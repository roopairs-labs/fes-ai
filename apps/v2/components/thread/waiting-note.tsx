"use client";

import { type ReactNode, useId, useState } from "react";
import { IconChevronDown } from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { EASE_OUT } from "@/lib/motion";
import { claimScrollIntent } from "@/lib/scroll-intent";
import { cn } from "@/lib/utils";

/** What a reply said while it waited for an answer it has since had. It stays
 *  closed, so it never reads as if it were still asking. */
export function WaitingNote({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const reduceMotion = useReducedMotion();
  return (
    <div className="w-full min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={(event) => {
          claimScrollIntent(event.currentTarget);
          setOpen(!open);
        }}
        className="flex cursor-pointer items-center gap-0.5 rounded-sm py-0.5 text-[12px]/4 font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground coarse:py-2.5"
      >
        {open ? "Hide" : "Show"} what was written while waiting
        <IconChevronDown
          size={12}
          className={cn("shrink-0 transition-transform duration-150", open && "rotate-180")}
        />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={panelId}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2, ease: EASE_OUT }}
            className="overflow-hidden"
          >
            <div className="mt-1 border-l-2 border-border pl-3">{children}</div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
