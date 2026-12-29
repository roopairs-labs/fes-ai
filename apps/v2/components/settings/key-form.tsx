"use client";

import { useState, type FormEvent, type KeyboardEvent } from "react";
import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";
import { KEY_PROVIDERS } from "@whirl/backend/convex/modelKeys/providers";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText } from "@/lib/integrations-data";
import { revealInPane } from "@/lib/reveal";
import { showToast } from "@/lib/toasts";
import { useKeyCardShown } from "./use-key-card-shown";

/* A ref for what turns up in a key card after a press, which on a phone can be
   below the screen. */
export const reveal = (node: HTMLElement | null) => {
  if (node) revealInPane(node);
};

/** The box a key is pasted into, and what the server said about it. */
export function KeyForm({
  provider,
  onSave,
  onCancel,
  submitLabel,
  inputRef,
}: {
  provider: ModelKeyProvider;
  onSave: (apiKey: string) => Promise<unknown>;
  /** When there's something to go back to. */
  onCancel?: () => void;
  submitLabel: string;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { isThisShown } = useKeyCardShown();
  const { name, keyStart } = KEY_PROVIDERS[provider];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await onSave(value);
      setValue("");
    } catch (cause) {
      const said = errorText(cause, "");
      setError(said || "Couldn't save that key. Try again?");
      /* Only the server's words. Without any, the connection may have dropped
         after the key was saved. */
      if (said && !isThisShown()) showToast(said);
    } finally {
      setPending(false);
    }
  };

  /* Settings closes on an Escape that nobody claimed. */
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !onCancel) return;
    event.preventDefault();
    event.stopPropagation();
    if (!pending) onCancel();
  };

  return (
    <form onSubmit={submit} onKeyDown={cancelOnEscape}>
      <div className="flex flex-wrap gap-2">
        <Input
          ref={inputRef}
          type="password"
          aria-label={`${name} API key`}
          placeholder={keyStart}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoFocus={Boolean(onCancel)}
          className="min-w-48 flex-1 font-mono text-xs read-only:opacity-50"
          /* Not `disabled`, which would take the cursor away from someone
             whose key gets turned down. */
          readOnly={pending}
        />
        <div className="ml-auto flex gap-2">
          {onCancel && (
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={onCancel}
            >
              Cancel
            </Button>
          )}
          <Button
            type="submit"
            variant="secondary"
            disabled={pending || !value.trim()}
          >
            {pending ? "Checking…" : submitLabel}
          </Button>
        </div>
      </div>
      {error && (
        <p
          ref={reveal}
          role="alert"
          className="mt-2 text-xs leading-relaxed text-destructive"
        >
          {error}
        </p>
      )}
    </form>
  );
}
