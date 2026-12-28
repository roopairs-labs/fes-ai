"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/* Small pieces the purchasing forms share: a labeled field with its error,
   and a button that arms into a real confirm on the first tap. */

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="flex flex-col gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        {hint && <span className="text-[11.5px] text-muted-foreground/70">{hint}</span>}
      </span>
      {children}
      {error && (
        <span role="alert" className="text-[12px] text-destructive">
          {error}
        </span>
      )}
    </label>
  );
}

/** Pick one, spelled out. Nothing is picked until the person does. */
export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex flex-wrap gap-x-4 gap-y-2 sm:grid sm:w-fit sm:grid-cols-[auto_auto]"
    >
      {options.map((option) => (
        <label key={option.value} className="flex cursor-pointer items-center gap-2 text-[13px] coarse:py-1.5">
          <input
            type="radio"
            name={name}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="size-3.5 accent-[var(--primary)] dark:scheme-dark coarse:size-5"
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}

/** A Disclosure that closes once its form is saved. Closing would drop the
 *  form's focus, so that goes to the line that opens it. Someone already
 *  typing elsewhere keeps theirs. */
export function useFold() {
  const [open, setOpen] = useState(false);
  const summaryRef = useRef<HTMLElement>(null);
  const fold = () => {
    const box = summaryRef.current?.parentElement;
    const { activeElement } = document;
    if (activeElement === document.body || box?.contains(activeElement)) summaryRef.current?.focus();
    setOpen(false);
  };
  return { open, onOpenChange: setOpen, summaryRef, fold };
}

/** An exception tucked under the usual controls until someone opens it. */
export function Disclosure({
  summary,
  summaryRef,
  open,
  onOpenChange,
  children,
}: {
  summary: string;
  summaryRef?: React.Ref<HTMLElement>;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={(event) => onOpenChange?.(event.currentTarget.open)}
      className="rounded-xl border border-border text-[13px]"
    >
      <summary
        ref={summaryRef}
        className="cursor-pointer rounded-xl px-3.5 py-3 font-medium tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {summary}
      </summary>
      <div className="flex flex-col gap-3 px-3.5 pb-3">{children}</div>
    </details>
  );
}

/** Small buttons grow to the app's touch size on phones and tablets. */
export const TOUCH_BUTTON = "coarse:h-9 coarse:px-3";

export const TEXTAREA_CLASS =
  "w-full resize-none rounded-lg bg-well px-3 py-2.5 text-[13px]/5 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] outline-none transition-shadow placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring";

/** Decline and cancel can't be undone, so the first tap only arms them.
 *  The arm quietly lapses if the second tap never comes. */
export function ArmButton({
  label,
  confirmLabel,
  busy,
  disabled,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  busy?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(id);
  }, [armed]);

  return (
    <Button
      size="sm"
      variant={armed ? "destructive" : "ghost"}
      disabled={disabled || busy}
      className={`min-w-[84px] ${TOUCH_BUTTON}`}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onConfirm();
      }}
    >
      {busy ? <Spinner /> : armed ? confirmLabel : label}
    </Button>
  );
}
