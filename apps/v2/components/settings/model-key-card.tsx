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
} from "@tabler/icons-react";
import type { ModelKeyView } from "@whirl/backend/convex/modelKeys/manage";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText } from "@/lib/integrations-data";
import { useModelKey } from "@/lib/model-key";
import { formatRelative } from "@/lib/relative-time";
import { revealInPane } from "@/lib/reveal";
import { SITE_NAME } from "@/lib/site";
import { showToast } from "@/lib/toasts";
import { useView } from "@/lib/view";
import { ArmRemoveButton } from "./arm-remove-button";
import { SettingsRow } from "./settings-rows";

const KEYS_URL = "https://openrouter.ai/keys";

/* Time to read a message, and for a slow phone to finish fading the card. */
const READ_MS = 2_000;

/** Says in a pop-up what the card says, when people may not see it there: the
 *  card has gone, or goes before they could read it. Leaving fades it out for
 *  a moment, and OpenRouter's answer can come during that. */
function usePopUpIfGone() {
  const gone = useRef(false);
  const unread = useRef<{ message: string; since: number } | null>(null);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      const last = unread.current;
      if (last && Date.now() - last.since < READ_MS) showToast(last.message);
    };
  }, []);

  return {
    tell(message: string) {
      if (gone.current) showToast(message);
      else unread.current = { message, since: Date.now() };
    },
    forget() {
      unread.current = null;
    },
  };
}

/* A ref for what turns up in the card after a press. The card is the last one
   on the page, so on a phone that can be below the screen. */
const reveal = (node: HTMLElement | null) => {
  if (node) revealInPane(node);
};

function statusLine(key: ModelKeyView): React.ReactNode {
  const ending = <span>Ends in {key.last4}</span>;
  if (key.status === "valid") {
    return (
      <>
        {ending} ·{" "}
        <span className="text-emerald-600 dark:text-emerald-400">
          <IconCheck size={11} className="mr-0.5 -mt-px inline" />
          {key.verifiedAt
            ? `Working, checked ${formatRelative(key.verifiedAt)}`
            : "Working"}
        </span>
      </>
    );
  }
  if (key.status === "invalid") {
    return (
      <>
        {ending} ·{" "}
        <span className="text-destructive">
          <IconAlertTriangleFilled size={11} className="mr-0.5 -mt-px inline" />
          OpenRouter turned this key down
        </span>
      </>
    );
  }
  return (
    <>
      {ending} ·{" "}
      <span className="text-amber-600 dark:text-amber-400">
        <IconAlertTriangle size={11} className="mr-0.5 -mt-px inline" />
        Not checked yet
      </span>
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
  /** When there's a working key to go back to. */
  onCancel?: () => void;
  submitLabel: string;
  inputRef: React.Ref<HTMLInputElement>;
}) {
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { tell, forget } = usePopUpIfGone();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    forget();
    try {
      await onSave(value);
      setValue("");
    } catch (cause) {
      const said = errorText(cause, "");
      setError(said || "Couldn't save that key. Try again?");
      /* Only the server's words. Without any, the connection may have dropped
         after the key was saved. */
      if (said) tell(said);
    } finally {
      setPending(false);
    }
  };

  const cancel = () => {
    forget();
    onCancel?.();
  };

  /* Settings closes on an Escape that nobody claimed. */
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !onCancel) return;
    event.preventDefault();
    event.stopPropagation();
    if (!pending) cancel();
  };

  return (
    <form onSubmit={submit} onKeyDown={cancelOnEscape}>
      <div className="flex flex-wrap gap-2">
        <Input
          ref={inputRef}
          type="password"
          aria-label="OpenRouter API key"
          placeholder="sk-or-…"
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
              onClick={cancel}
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

type ModelKeyCardProps = { inputRef: React.Ref<HTMLInputElement> };

/* Settings > Models > Advanced: the user's own OpenRouter key. Every chat runs
   on it when it works; the deployment's shared key (if any) covers the rest.

   Settings stays on the page after it closes, so each visit gets a fresh card:
   a key that was typed and never saved doesn't stay behind with it. */
export function ModelKeyCard(props: ModelKeyCardProps) {
  const { settingsOpen } = useView();
  return <KeyCard key={String(settingsOpen)} {...props} />;
}

function KeyCard({ inputRef }: ModelKeyCardProps) {
  const { settings, saveKey, recheckKey, removeKey } = useModelKey();
  const [checking, setChecking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const { tell, forget } = usePopUpIfGone();
  const key = settings?.key ?? null;
  const working = key?.status === "valid";

  const stopReplacing = () => {
    flushSync(() => setReplacing(false));
    /* The field took the cursor with it, unless they had already moved on to
       something else. */
    if (document.activeElement === document.body) replaceButton.current?.focus();
  };

  const save = async (apiKey: string) => {
    await saveKey(apiKey);
    stopReplacing();
  };

  const recheck = async () => {
    setChecking(true);
    forget();
    try {
      const { status } = await recheckKey();
      if (status === "invalid")
        tell(
          "OpenRouter turned your key down. Copy a fresh one from openrouter.ai/keys.",
        );
    } catch (cause) {
      showToast(errorText(cause, "Couldn't check that key. Try again?"));
    } finally {
      setChecking(false);
    }
  };

  const remove = () => {
    removeKey().catch((cause: unknown) =>
      showToast(errorText(cause, "Couldn't remove that key. Try again?")),
    );
  };

  const description =
    settings === undefined
      ? "\u00a0"
      : !settings?.canStore
        ? "Saving a key isn't set up here yet."
        : key
          ? statusLine(key)
          : settings.deploymentKey
            ? `${SITE_NAME} reaches its models through OpenRouter. Add a key from your own OpenRouter account to use every model. OpenRouter then bills you for what you use.`
            : "Chat needs an OpenRouter key to work. Add one from your own account. OpenRouter then bills you for what you use.";

  return (
    <SettingsRow
      title="OpenRouter key"
      description={description}
      control={
        key && (
          <div className="flex items-center gap-1">
            {!working && (
              <Button
                variant="secondary"
                size="sm"
                disabled={checking}
                onClick={recheck}
              >
                {checking ? "Checking…" : "Check again"}
              </Button>
            )}
            {working && !replacing && (
              <Button
                ref={replaceButton}
                variant="secondary"
                size="sm"
                aria-label="Replace OpenRouter key"
                onClick={() => setReplacing(true)}
              >
                Replace
              </Button>
            )}
            <ArmRemoveButton label="OpenRouter key" onRemove={remove} />
          </div>
        )
      }
    >
      {settings?.canStore && (replacing || !working) && (
        <div ref={replacing ? reveal : undefined}>
          <KeyForm
            onSave={save}
            onCancel={working ? stopReplacing : undefined}
            submitLabel={key ? "Replace key" : "Save key"}
            inputRef={inputRef}
          />
          <p className="mt-3 text-xs/5 text-muted-foreground">
            Your key is encrypted. Once it&apos;s saved, we only show its last
            four characters.{" "}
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
