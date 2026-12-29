"use client";

import { IconChevronDown } from "@tabler/icons-react";
import type { RunOutChoice } from "@whirl/backend/convex/aiPlans/tables";

import { SELECT } from "@/components/team/role-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const CHOICES: Record<RunOutChoice, { label: string; detail: string }> = {
  ask: { label: "Ask me", detail: "The reply says what happened, and you pick." },
  next: { label: "Use my next plan or key", detail: "The reply moves down your order." },
  credits: { label: "Use my credits", detail: "The reply runs on FES AI's own model." },
};

export function RunOutPicker({
  value,
  offers,
  onChange,
  disabled,
}: {
  value: RunOutChoice;
  offers: RunOutChoice[];
  onChange: (choice: RunOutChoice) => void;
  disabled: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`When a plan or key runs out: ${CHOICES[value].label}`}
        disabled={disabled}
        className={cn(SELECT, "inline-flex cursor-pointer items-center gap-1 pr-1.5 transition-colors hover:bg-muted")}
      >
        {CHOICES[value].label}
        <IconChevronDown size={14} className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next !== value) onChange(next as RunOutChoice);
          }}
        >
          {offers.map((choice) => (
            <DropdownMenuRadioItem key={choice} value={choice} closeOnClick className="py-1.5">
              <span className="min-w-0">
                <span className="block text-[13px]/5 font-medium">{CHOICES[choice].label}</span>
                <span className="block text-[12px]/4 text-muted-foreground">{CHOICES[choice].detail}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
