"use client";

import { Input } from "@/components/ui/input";
import { useSavedText } from "@/lib/saved-text";
import { cn } from "@/lib/utils";
import { SaveMark, SaveProblem } from "./save-status";
import { SettingsRow } from "./settings-rows";

/** A name in a one-line box that saves when you leave it. */
export function SavedNameRow({
  label,
  autoComplete,
  className,
  ...text
}: {
  label: string;
  autoComplete: string;
  /** How wide the box is. */
  className?: string;
} & Parameters<typeof useSavedText>[0]) {
  const box = useSavedText(text);
  return (
    <SettingsRow
      title={label}
      control={
        <div className="relative">
          <Input
            value={box.value}
            onChange={(event) => {
              box.type(event.target.value);
              /* Autofill writes both names while the cursor is in one. */
              if (event.target !== document.activeElement) void box.leave();
            }}
            onBlur={box.blur}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            autoComplete={autoComplete}
            aria-label={label}
            className={cn("w-44 pr-8", className)}
          />
          <SaveMark status={box.status} />
        </div>
      }
    >
      {box.problem && <SaveProblem box={box} />}
    </SettingsRow>
  );
}
