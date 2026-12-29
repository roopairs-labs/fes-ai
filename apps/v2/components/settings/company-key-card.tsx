"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import {
  IconAlertTriangle,
  IconAlertTriangleFilled,
  IconCheck,
  IconExternalLink,
  IconKeyFilled,
} from "@tabler/icons-react";
import type { AdminKeyView } from "@whirl/backend/convex/workspaceModelKeys/tables";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCompanyKey } from "@/lib/company-key";
import { errorText } from "@/lib/integrations-data";
import { formatRelative } from "@/lib/relative-time";
import { revealInPane } from "@/lib/reveal";
import { showToast } from "@/lib/toasts";
import { ArmRemoveButton } from "./arm-remove-button";
import { SettingsRow } from "./settings-rows";

const KEYS_URL = "https://openrouter.ai/keys";

const reveal = (node: HTMLElement | null) => {
  if (node) revealInPane(node);
};

function statusLine(key: AdminKeyView): React.ReactNode {
  const ending = <span>Ends in {key.last4}</span>;
  const added = key.addedByName ? (
    <span>Added by {key.addedByName}</span>
  ) : (
    <span>Added {formatRelative(key.addedAt)}</span>
  );
  const state =
    key.status === "valid" ? (
      <span className="text-emerald-600 dark:text-emerald-400">
        <IconCheck size={11} className="mr-0.5 -mt-px inline" />
        {key.verifiedAt ? `Working, checked ${formatRelative(key.verifiedAt)}` : "Working"}
      </span>
    ) : key.status === "invalid" ? (
      <span className="text-destructive">
        <IconAlertTriangleFilled size={11} className="mr-0.5 -mt-px inline" />
        OpenRouter turned this key down
      </span>
    ) : (
      <span className="text-amber-600 dark:text-amber-400">
        <IconAlertTriangle size={11} className="mr-0.5 -mt-px inline" />
        Not checked yet
      </span>
    );
  return (
    <>
      {ending} · {state}
      <span className="whitespace-nowrap"> · {added}</span>
    </>
  );
}

function KeyForm({
  onSave,
  onCancel,
  submitLabel,
  inputRef,
}: {
  onSave: (apiKey: string) => Promise<unknown>;
  onCancel?: () => void;
  submitLabel: string;
  inputRef: React.Ref<HTMLInputElement>;
}) {
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false;
  }, []);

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
      if (said && !alive.current) showToast(said);
    } finally {
      setPending(false);
    }
  };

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
          aria-label="Workspace API key"
          placeholder="sk-or-…"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          autoFocus={Boolean(onCancel)}
          className="min-w-48 flex-1 font-mono text-xs read-only:opacity-50"
          readOnly={pending}
        />
        <div className="ml-auto flex gap-2">
          {onCancel && (
            <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" variant="secondary" disabled={pending || !value.trim()}>
            {pending ? "Checking…" : submitLabel}
          </Button>
        </div>
      </div>
      {error && (
        <p ref={reveal} role="alert" className="mt-2 text-xs leading-relaxed text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/** Settings > Workspace: the key people here can use for a reply when they
 *  have not saved one of their own. Renders nothing while the switch is off,
 *  and never shows the key. */
export function CompanyKeyCard() {
  const { settings, failed, retry, saveKey, recheckKey, removeKey } = useCompanyKey();
  const [checking, setChecking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cursorToReplace = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false;
  }, []);

  if (failed) {
    return (
      <SettingsRow
        icon={IconKeyFilled}
        title="Workspace key"
        description="Couldn't load the workspace key."
        control={
          <Button variant="secondary" size="sm" onClick={retry}>
            Try again
          </Button>
        }
      />
    );
  }

  if (!settings || settings.role === "member") return null;

  const key = settings.key;
  const working = key?.status === "valid";

  const moveCursor = () => {
    if (!cursorToReplace.current || !replaceButton.current) return;
    cursorToReplace.current = false;
    if (document.activeElement === document.body) replaceButton.current.focus();
  };

  return (
    <CompanyKeyBody
      canStore={settings.canStore}
      keyView={key}
      working={working}
      checking={checking}
      replacing={replacing}
      replaceButton={replaceButton}
      inputRef={inputRef}
      moveCursor={moveCursor}
      onReplace={() => setReplacing(true)}
      onClose={() => {
        flushSync(() => setReplacing(false));
        moveCursor();
      }}
      onSave={async (apiKey) => {
        const saved = await saveKey(apiKey);
        cursorToReplace.current = saved.status === "valid";
        flushSync(() => setReplacing(false));
        moveCursor();
      }}
      onRecheck={async () => {
        setChecking(true);
        try {
          const checked = await recheckKey();
          if (checked.status === "invalid" && !alive.current) {
            showToast("OpenRouter turned this key down. Paste a fresh one.");
          }
        } catch (cause) {
          showToast(errorText(cause, "Couldn't check that key. Try again?"));
        } finally {
          setChecking(false);
        }
      }}
      onRemove={() => {
        removeKey().catch((cause: unknown) =>
          showToast(errorText(cause, "Couldn't remove that key. Try again?")),
        );
      }}
    />
  );
}

function CompanyKeyBody({
  canStore,
  keyView,
  working,
  checking,
  replacing,
  replaceButton,
  inputRef,
  moveCursor,
  onReplace,
  onClose,
  onSave,
  onRecheck,
  onRemove,
}: {
  canStore: boolean;
  keyView: AdminKeyView | null;
  working: boolean;
  checking: boolean;
  replacing: boolean;
  replaceButton: React.RefObject<HTMLButtonElement | null>;
  inputRef: React.RefObject<HTMLInputElement | null>;
  moveCursor: () => void;
  onReplace: () => void;
  onClose: () => void;
  onSave: (apiKey: string) => Promise<void>;
  onRecheck: () => Promise<void>;
  onRemove: () => void;
}) {
  useEffect(moveCursor, [working, replacing]);

  const description = !canStore
    ? "Saving a key isn't set up here yet."
    : keyView
      ? statusLine(keyView)
      : "People in this workspace can use this key for replies when they don't have their own.";

  return (
    <SettingsRow
      icon={IconKeyFilled}
      title="Workspace key"
      description={description}
      stackOnPhone
      control={
        keyView && (
          <div className="flex items-center gap-1">
            {!working && (
              <Button variant="secondary" size="sm" disabled={checking} onClick={onRecheck}>
                {checking ? "Checking…" : "Check again"}
              </Button>
            )}
            {working && canStore && !replacing && (
              <Button
                ref={replaceButton}
                variant="secondary"
                size="sm"
                aria-label="Replace workspace key"
                onClick={onReplace}
              >
                Replace
              </Button>
            )}
            <ArmRemoveButton label="workspace key" onRemove={onRemove} />
          </div>
        )
      }
    >
        {canStore && (replacing || !working) && (
          <div ref={replacing ? reveal : undefined}>
            <KeyForm
              onSave={onSave}
              onCancel={working ? onClose : undefined}
              submitLabel={keyView ? "Replace key" : "Save key"}
              inputRef={inputRef}
            />
            <p className="mt-3 text-xs/5 text-muted-foreground">
              The key is encrypted. After you save it, only the last four characters are shown.{" "}
              <a
                href={KEYS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline underline-offset-4 hover:text-foreground"
              >
                Get a key at openrouter.ai/keys
                <IconExternalLink size={12} />
              </a>
            </p>
          </div>
        )}
      </SettingsRow>
  );
}
