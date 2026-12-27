"use client";

import { IconChevronDown, IconLoader2 } from "@tabler/icons-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ROLE_LABELS, type TeamRole } from "@/lib/team-access";
import { ROLE_DETAILS } from "@/lib/team-list";
import { cn } from "@/lib/utils";

export const SELECT =
  "h-8 coarse:h-9 rounded-lg bg-transparent px-2 text-[13px] ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** Picks a role, with one line on what each can do. */
export function RolePicker<Role extends TeamRole>({
  label,
  value,
  roles,
  onChange,
  saving = false,
  disabled = false,
  className,
}: {
  label: string;
  value: TeamRole;
  roles: readonly Role[];
  onChange: (role: Role) => void;
  /** The new role is on its way to the server. */
  saving?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const offered: readonly TeamRole[] = roles;
  const options = offered.includes(value) ? offered : [value, ...offered];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${label}: ${ROLE_LABELS[value]}${saving ? ", saving" : ""}`}
        disabled={disabled || saving}
        className={cn(SELECT, "inline-flex cursor-pointer items-center gap-1 pr-1.5 transition-colors hover:bg-muted", className)}
      >
        {ROLE_LABELS[value]}
        {saving ? (
          <IconLoader2 size={14} className="animate-spin text-muted-foreground" />
        ) : (
          <IconChevronDown size={14} className="text-muted-foreground" />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next !== value) onChange(next as Role);
          }}
        >
          {options.map((role) => (
            <DropdownMenuRadioItem key={role} value={role} closeOnClick className="py-1.5">
              <span className="min-w-0">
                <span className="block text-[13px]/5 font-medium">{ROLE_LABELS[role]}</span>
                <span className="block text-[12px]/4 text-muted-foreground">{ROLE_DETAILS[role]}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
