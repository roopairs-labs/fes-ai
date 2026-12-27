"use client";

import { IconCheck } from "@tabler/icons-react";

/* A wrap of selectable chips for picking several things at once: the same
   monochrome language as the settings capsules (primary ink when on, a well
   when off), sized to sit in a form. */

export type ToggleChipOption = {
  value: string;
  label: string;
  hint?: string;
  disabled?: boolean;
};

export function ToggleChips({
  options,
  selected,
  onToggle,
  "aria-label": ariaLabel,
}: {
  options: ToggleChipOption[];
  selected: readonly string[];
  onToggle: (value: string) => void;
  "aria-label"?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const on = selected.some(
          (value) => value.toLowerCase() === option.value.toLowerCase(),
        );
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            disabled={option.disabled}
            title={option.hint}
            onClick={() => onToggle(option.value)}
            className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px]/4 font-medium transition-[background-color,color,opacity] duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
              on
                ? "bg-primary text-primary-foreground"
                : "bg-well text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] enabled:hover:bg-[color-mix(in_oklch,var(--well),var(--foreground)_5%)] enabled:hover:text-foreground"
            }`}
          >
            {on && <IconCheck size={13} stroke={2.5} />}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
