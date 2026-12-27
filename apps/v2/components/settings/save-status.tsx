import { IconCheck, IconLoader2 } from "@tabler/icons-react";

import type { SavedText } from "@/lib/saved-text";

/* What a box that saves by itself says about the last thing typed in it. */

/** The line under a box that also saves while you type. It always says
 *  something, so nothing below it moves while a save comes and goes. */
export function SaveLine({ box }: { box: SavedText }) {
  if (box.problem) return <SaveProblem box={box} />;
  return (
    <p className="text-xs/5 text-muted-foreground">
      {box.status === "untouched" && "Saves by itself."}
      {(box.status === "typing" || box.status === "saving") && "Saving…"}
      <span role="status">{box.status === "saved" && "Saved."}</span>
    </p>
  );
}

/** The same inside a one-line box, at its right end. The box needs a
 *  `relative` wrapper and room for it (`pr-8`). */
export function SaveMark({ status }: Pick<SavedText, "status">) {
  return (
    <span
      role="status"
      className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-muted-foreground"
    >
      {status === "saving" && (
        <>
          <IconLoader2 size={14} className="animate-spin" />
          <span className="sr-only">Saving…</span>
        </>
      )}
      {status === "saved" && (
        <>
          <IconCheck size={14} />
          <span className="sr-only">Saved.</span>
        </>
      )}
    </span>
  );
}

export function SaveProblem({ box }: { box: SavedText }) {
  return (
    <p
      role="alert"
      className="flex flex-wrap gap-x-2 text-xs/5 text-destructive"
    >
      {box.problem}
      {box.canRetry && (
        <button
          type="button"
          onClick={() => void box.leave()}
          className="cursor-pointer rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Try again
        </button>
      )}
    </p>
  );
}
