import type { ReactNode } from "react";
import { IconAlertTriangle } from "@tabler/icons-react";

import { cn } from "@/lib/utils";
import { formatPhone, telHref } from "./fes-format";

/* Small building blocks every FES card shares, on Whirl's well surface and
   the --fes-* token contract (docs/fes/ARCHITECTURE.md). Fallbacks keep the
   cards legible before the tokens land in globals.css. */

export const WELL =
  "rounded-2xl bg-well shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]";

export const GREEN_TEXT = "text-[var(--fes-green-text,#177A4F)] dark:text-emerald-400";

export function FesPill({
  children,
  tone = "muted",
  title,
}: {
  children: ReactNode;
  tone?: "muted" | "green" | "warm";
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-full items-center rounded-full px-2 py-0.5 text-[11.5px]/4",
        tone === "green" &&
          "bg-[var(--fes-green-tint,#E5EEE7)] text-[var(--fes-green-text,#177A4F)] dark:bg-emerald-400/10 dark:text-emerald-300",
        tone === "warm" &&
          "bg-[var(--fes-warm,#F3EDE6)] text-foreground/80 dark:bg-amber-200/10 dark:text-amber-100/80",
        tone === "muted" && "bg-foreground/[0.05] text-muted-foreground",
      )}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}

/** On touch, an invisible hit area around a small text link. A line of text
 *  alone is 16px tall, too little for a thumb; this makes it 36px. */
export const TAP_AREA = "relative coarse:before:absolute coarse:before:-inset-x-1.5 coarse:before:-inset-y-2.5";

/** A phone as a call link, or as plain text when it can't be dialled. */
export function PhoneLink({ phone }: { phone: string }) {
  const tel = telHref(phone);
  const text = formatPhone(phone);
  return tel ? (
    <a href={tel} className={cn(TAP_AREA, "underline-offset-2 hover:underline")}>
      {text}
    </a>
  ) : (
    <span>{text}</span>
  );
}

/** A readable failure, never a stack trace. */
export function FesErrorNotice({ message }: { message: string }) {
  return (
    <div
      role="status"
      className="mb-2 flex w-full max-w-xl items-start gap-2 rounded-2xl bg-[var(--fes-warm,#F3EDE6)] px-3.5 py-3 text-[13px]/5 text-foreground/85 dark:bg-amber-200/10 dark:text-amber-50/85"
    >
      <IconAlertTriangle size={16} stroke={2} className="mt-0.5 shrink-0 opacity-70" />
      <span className="min-w-0">{message}</span>
    </div>
  );
}

/** Streaming placeholder: quiet bars the size of the card that's coming. */
export function FesSkeleton({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div aria-busy="true" aria-label={label} className="mb-2 flex w-full max-w-xl flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cn(WELL, "flex flex-col gap-2 px-4 py-3.5")}>
          <span className="h-3 w-2/5 animate-pulse rounded-full bg-foreground/10" />
          <span className="h-2.5 w-3/5 animate-pulse rounded-full bg-foreground/[0.07]" />
        </div>
      ))}
    </div>
  );
}

/** The directory's own notes on a result, under its card. */
export function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-[12px]/4 text-muted-foreground">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

export function SectionHead({ title, count }: { title: string; count?: number }) {
  return (
    <div className="mb-2 flex items-baseline gap-1.5 text-[13px]/5 font-medium">
      {title}
      {count !== undefined && (
        <span className="font-normal text-muted-foreground">{count}</span>
      )}
    </div>
  );
}
