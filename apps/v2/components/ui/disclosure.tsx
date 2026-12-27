"use client";

import { IconChevronDown } from "@tabler/icons-react";

export function Disclosure({
  title,
  description,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  description: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 p-4 text-left"
      >
        <span>
          <span className="block text-sm font-medium">{title}</span>
          <span className="block text-[13px] text-muted-foreground">{description}</span>
        </span>
        <IconChevronDown size={16} className={open ? "rotate-180" : ""} />
      </button>
      {open && <div className="border-t border-border p-4">{children}</div>}
    </section>
  );
}
