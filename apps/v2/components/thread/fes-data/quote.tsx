"use client";

import { useState } from "react";

/** A longer passage folds to a few lines. */
const FOLD_AT = 280;

/** A document's own words. */
export function Quote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > FOLD_AT;
  return (
    <div className="flex flex-col items-start gap-1">
      <blockquote
        className={
          long && !open
            ? "line-clamp-5 border-l-2 border-border pl-2.5 text-[13px]/5 break-words whitespace-pre-wrap"
            : "border-l-2 border-border pl-2.5 text-[13px]/5 break-words whitespace-pre-wrap"
        }
      >
        {text}
      </blockquote>
      {long && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="rounded-full py-1 text-[12px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
