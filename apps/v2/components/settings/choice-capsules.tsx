"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { Icon } from "@tabler/icons-react";

import { cn } from "@/lib/utils";

/* The settings pages' radio control: a row of selectable capsules.
   Monochrome flat — the selected one fills with primary ink, the rest sit
   in wells and lift on hover. One Tab stop, and the arrow keys pick. */
export function ChoiceCapsules<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon?: Icon }[];
  "aria-label"?: string;
}) {
  return (
    <RadioGroup<T>
      value={value}
      onValueChange={(next) => onChange(next)}
      aria-label={ariaLabel}
      className="flex gap-2"
    >
      {options.map(({ value: option, label, icon: OptionIcon }) => (
        <Radio.Root
          key={option}
          value={option}
          nativeButton
          render={<button />}
          /* The group itself only looks at what is picked when it first shows. */
          tabIndex={value === option ? 0 : -1}
          className={cn(
            "flex h-9 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full text-[13.5px]/4 font-medium transition-[background-color,color] duration-150",
            value === option
              ? "bg-primary text-primary-foreground"
              : "bg-well text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] hover:bg-[color-mix(in_oklch,var(--well),var(--foreground)_5%)] hover:text-foreground",
          )}
        >
          {OptionIcon && <OptionIcon size={16} />}
          {label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
