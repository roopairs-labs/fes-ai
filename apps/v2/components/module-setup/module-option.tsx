"use client";

import {
  IconCircleCheckFilled,
  IconClipboardListFilled,
  IconPackage,
  IconPuzzleFilled,
  IconRobotFace,
  type Icon,
} from "@tabler/icons-react";

import { MODULES, type ModuleKey } from "@/lib/module-preferences";
import { cn } from "@/lib/utils";

export const MODULE_ICONS: Record<ModuleKey, Icon> = {
  /* Same glyphs the sidebar rows wear, so the choice and the row match. */
  integrations: IconPuzzleFilled,
  agents: IconRobotFace,
  orders: IconPackage,
  requests: IconClipboardListFilled,
};

/* One module as a pressable card: icon, name, an honest line about what it
   does, and a check when it's in. A toggle button, so any of them, all of
   them or none can be on. */
export function ModuleOption({
  module,
  selected,
  disabled,
  onToggle,
}: {
  module: ModuleKey;
  selected: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const { label, description } = MODULES[module];
  const ModuleIcon = MODULE_ICONS[module];
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "flex w-full cursor-pointer items-start gap-3 rounded-xl p-3 text-left transition-[background-color,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-60",
        selected
          ? "bg-well shadow-[inset_0_0_0_1.5px_var(--primary)]"
          : "bg-well shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] hover:bg-[color-mix(in_oklch,var(--well),var(--foreground)_5%)]",
      )}
    >
      <ModuleIcon size={18} className="mt-0.5 shrink-0 text-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px]/5 font-medium text-foreground">{label}</span>
        <span className="mt-0.5 block text-[12.5px]/[18px] text-muted-foreground">{description}</span>
      </span>
      <IconCircleCheckFilled
        size={18}
        aria-hidden
        className={cn(
          "mt-0.5 shrink-0 text-primary transition-opacity duration-150",
          selected ? "opacity-100" : "opacity-0",
        )}
      />
    </button>
  );
}
