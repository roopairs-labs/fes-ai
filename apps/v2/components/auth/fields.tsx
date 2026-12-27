"use client";

import { useId, useState } from "react";
import type { TablerIcon } from "@tabler/icons-react";
import { IconEye, IconEyeOff, IconLockFilled } from "@tabler/icons-react";

/* Flat v2 field shells: ring-border at rest, ring-ring when focused —
   same recipe as ui/input.tsx, plus a leading glyph. */
const SHELL =
  "flex h-10 items-center rounded-lg ring-1 ring-border transition-shadow focus-within:ring-2 focus-within:ring-ring";
const INPUT = "h-full min-w-0 flex-1 bg-transparent text-sm outline-none";

/* The field's name sits above it, so it outlasts the first keystroke. Same
   look as the request form these steps lead into (team/access-gate.tsx). */
function Labelled({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      {children}
    </div>
  );
}

export function IconField({
  icon,
  type,
  label,
  value,
  onChange,
  describedBy,
  autoComplete,
  required,
  readOnly,
  autoFocus,
}: {
  icon: TablerIcon;
  type: "email" | "text";
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Id of the text that says what to enter. */
  describedBy?: string;
  autoComplete?: string;
  required?: boolean;
  /** Filled in for them, and not theirs to change. */
  readOnly?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const Glyph = icon;
  return (
    <Labelled id={id} label={label}>
      <div className={`${SHELL} ${readOnly ? "bg-muted" : ""}`}>
        <span
          aria-hidden
          className="flex h-full w-9 shrink-0 items-center justify-center text-muted-foreground"
        >
          <Glyph size={15} />
        </span>
        <input
          id={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={describedBy}
          autoComplete={autoComplete}
          required={required}
          readOnly={readOnly}
          autoFocus={autoFocus}
          className={`${INPUT} pr-3`}
        />
      </div>
    </Labelled>
  );
}

export function PasswordField({
  label,
  value,
  onChange,
  minLength,
  autoComplete,
  required,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** For choosing a password. The rule shows from the start, and a shorter
   *  one is explained at the field instead of being submitted. */
  minLength?: number;
  autoComplete?: string;
  required?: boolean;
}) {
  const id = useId();
  const ruleId = useId();
  const [show, setShow] = useState(false);
  const [refused, setRefused] = useState(false);
  const rule = minLength ? `Use at least ${minLength} characters.` : "";
  const tooShort = value !== "" && value.length < (minLength ?? 0);
  const Glyph = show ? IconEyeOff : IconEye;
  return (
    <Labelled id={id} label={label}>
      <div className={SHELL}>
        <span
          aria-hidden
          className="flex h-full w-9 shrink-0 items-center justify-center text-muted-foreground"
        >
          <IconLockFilled size={15} />
        </span>
        <input
          id={id}
          /* Not the minLength attribute: browsers only hold typed text to it,
             so a password manager could fill in a short one. */
          ref={(input) => input?.setCustomValidity(tooShort ? rule : "")}
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => {
            setRefused(false);
            onChange(e.target.value);
          }}
          onInvalid={(e) => {
            if (!tooShort) return;
            e.preventDefault();
            e.currentTarget.focus();
            setRefused(true);
          }}
          aria-invalid={refused}
          aria-describedby={rule ? ruleId : undefined}
          autoComplete={autoComplete}
          required={required}
          className={`${INPUT} pr-1`}
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-label={show ? "Hide password" : "Show password"}
          className="mr-1 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Glyph size={15} />
        </button>
      </div>
      {rule && (
        <div id={ruleId} className="text-xs">
          <p role="alert" className="text-destructive">
            {refused && `Too short. ${rule}`}
          </p>
          {!refused && <p className="text-muted-foreground">{rule}</p>}
        </div>
      )}
    </Labelled>
  );
}

export function CodeField({
  label,
  value,
  onChange,
  describedBy,
  placeholder,
  autoFocus,
  required,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Id of the text that says where the code comes from. */
  describedBy: string;
  /** What a code looks like, never what the field is. */
  placeholder?: string;
  autoFocus?: boolean;
  required?: boolean;
}) {
  const id = useId();
  return (
    <Labelled id={id} label={label}>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={describedBy}
        placeholder={placeholder}
        autoComplete="one-time-code"
        autoFocus={autoFocus}
        required={required}
        className="h-11 w-full rounded-lg text-center text-lg font-medium tracking-[0.4em] tabular-nums ring-1 ring-border transition-shadow outline-none placeholder:text-base placeholder:font-normal placeholder:tracking-[0.2em] placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
      />
    </Labelled>
  );
}
