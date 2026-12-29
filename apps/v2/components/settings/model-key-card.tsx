"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ModelKeySettings } from "@whirl/backend/convex/modelKeys/manage";
import { KEY_PROVIDERS } from "@whirl/backend/convex/modelKeys/providers";
import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";

import { SectionErrorFallback } from "@/components/errors/section-error-boundary";
import { Button } from "@/components/ui/button";
import { useCachedList } from "@/lib/cached-list";
import { errorText } from "@/lib/integrations-data";
import { useModelKey } from "@/lib/model-key";
import { SITE_NAME } from "@/lib/site";
import { showToast } from "@/lib/toasts";
import { ArmRemoveButton } from "./arm-remove-button";
import { ChangeAnnouncement } from "./change-announcement";
import { KeyForm, reveal } from "./key-form";
import { KeyPageLink } from "./key-page-link";
import { KeyStatus } from "./key-status";
import { PauseButton } from "./pause-button";
import { SettingsRow } from "./settings-rows";
import { useKeyCardShown } from "./use-key-card-shown";

const CANT_STORE = "Saving a key isn't set up here yet.";
const WORKSPACE_OFF = "Your workspace turned off using your own keys.";

/* What the card says on its own, under Advanced. Only OpenRouter's is shown
   there. */
function aloneDescription(settings: ModelKeySettings | null | undefined) {
  if (settings === undefined) return "\u00a0";
  if (settings?.workspaceOff) {
    return settings.key ? (
      <>
        <KeyStatus saved={settings.key} workspaceOff />
        <span className="block">{WORKSPACE_OFF}</span>
      </>
    ) : (
      WORKSPACE_OFF
    );
  }
  if (!settings?.canStore) return CANT_STORE;
  if (settings.key) return <KeyStatus saved={settings.key} />;
  return settings.deploymentKey
    ? `${SITE_NAME} reaches its models through OpenRouter. Add a key from your own OpenRouter account to use every model. OpenRouter then bills you for what you use.`
    : "Chat needs an OpenRouter key to work. Add one from your own account. OpenRouter then bills you for what you use.";
}

/* What a row in a list of keys says: where the key stands, then who sends the
   bill. */
function listedDescription(
  provider: ModelKeyProvider,
  settings: ModelKeySettings | null | undefined,
) {
  const { name, keysPage } = KEY_PROVIDERS[provider];
  const chatNeedsIt = provider === "openrouter" && !settings?.deploymentKey;
  const standing = () => {
    if (settings === undefined) return "\u00a0";
    if (settings?.key) return <KeyStatus saved={settings.key} workspaceOff={settings.workspaceOff} />;
    if (settings?.workspaceOff) return "No key saved";
    if (!settings?.canStore) return CANT_STORE;
    return chatNeedsIt ? "No key saved. Chat needs one to work." : "No key saved";
  };
  return (
    <>
      <span className="block">{standing()}</span>
      <span className="block">
        {settings?.workspaceOff ? (
          WORKSPACE_OFF
        ) : (
          <>
            {name} bills you for what you use.{" "}
            <KeyPageLink keysPage={keysPage}>{name} keys</KeyPageLink>
          </>
        )}
      </span>
    </>
  );
}

/* The user's own key with one provider. On its own under Settings > Models >
   Advanced, or `listed` as one row of "Your API keys". */
export function ModelKeyCard({
  provider,
  inputRef,
  listed = false,
  folded = false,
}: {
  provider: ModelKeyProvider;
  inputRef?: React.Ref<HTMLInputElement>;
  listed?: boolean;
  /** With no key saved, keep the form behind an "Add key" button. */
  folded?: boolean;
}) {
  const { settings, failed, retry, saveKey, recheckKey, removeKey, setKeyPaused } =
    useModelKey(provider);
  const [checking, setChecking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [adding, setAdding] = useState(false);
  /* The button that opens the form. */
  const opener = useRef<HTMLButtonElement>(null);
  const cursorToOpener = useRef(false);
  const { isAnyShown } = useKeyCardShown();
  /* Whether this row had a key that could be paused last time, so it keeps its
     room while the answer is on its way. */
  const pausable = useMemo(
    () => (settings ? [Boolean(settings.canPause && settings.key)] : undefined),
    [settings],
  );
  const roomForPause = useCachedList(`model-key-pausable-${provider}`, pausable)?.[0] === true;
  const { name, keysPage } = KEY_PROVIDERS[provider];
  const key = settings?.key ?? null;
  const hasKey = key !== null;
  const working = key?.status === "valid";
  const paused = key?.paused === true;
  /* Where the workspace doesn't allow it, removing is all there is to do. */
  const canSave = Boolean(settings?.canStore) && !settings?.workspaceOff;
  if (adding && hasKey) setAdding(false);
  const showForm =
    canSave &&
    (replacing || adding || (!working && (hasKey || !folded)));

  /* A button or the form takes the cursor with it when it goes. The form can
     go after a new key is saved, when the page hears that the key works. */
  const moveCursor = () => {
    if (!cursorToOpener.current || !opener.current) return;
    cursorToOpener.current = false;
    /* Unless they had already moved on to something else. */
    if (document.activeElement === document.body) opener.current.focus();
  };
  useEffect(moveCursor, [working, hasKey, replacing, adding]);

  const closeForm = () => {
    flushSync(() => setReplacing(false));
    moveCursor();
  };

  const cancel = () => {
    cursorToOpener.current = true;
    flushSync(() => {
      setReplacing(false);
      setAdding(false);
    });
    moveCursor();
  };

  const save = async (apiKey: string) => {
    const { status } = await saveKey(apiKey);
    cursorToOpener.current = status === "valid";
    closeForm();
  };

  const recheck = async () => {
    setChecking(true);
    try {
      const { status } = await recheckKey();
      if (status === "invalid" && !isAnyShown())
        showToast(
          `${name} turned your key down. Copy a fresh one from ${keysPage}.`,
        );
    } catch (cause) {
      showToast(errorText(cause, `Couldn't check your ${name} key. Try again?`));
    } finally {
      setChecking(false);
    }
  };

  const pause = (next: boolean) => {
    setKeyPaused(next).catch((cause: unknown) => {
      showToast(errorText(cause, `Couldn't ${next ? "pause" : "resume"} your ${name} key. Try again?`));
    });
  };

  const remove = () => {
    /* A folded row gets its "Add key" button back. */
    cursorToOpener.current = folded;
    removeKey().catch((cause: unknown) => {
      cursorToOpener.current = false;
      showToast(errorText(cause, `Couldn't remove your ${name} key. Try again?`));
    });
  };

  if (failed) {
    return (
      <SectionErrorFallback
        label={`Your ${name} key`}
        variant="inline"
        onRetry={retry}
      />
    );
  }

  const controls = () => {
    if (key) {
      return (
        <div className="flex items-center gap-1">
          {!working && !paused && !settings?.workspaceOff && (
            <Button
              variant="secondary"
              size="sm"
              disabled={checking}
              onClick={recheck}
            >
              {checking ? "Checking…" : "Check again"}
            </Button>
          )}
          {working && canSave && !replacing && (
            <Button
              ref={opener}
              variant="secondary"
              size="sm"
              aria-label={`Replace ${name} key`}
              onClick={() => setReplacing(true)}
            >
              Replace
            </Button>
          )}
          {settings?.canPause && !settings.workspaceOff && (
            <PauseButton label={`${name} key`} paused={paused} onChange={pause} />
          )}
          <ArmRemoveButton label={`${name} key`} onRemove={remove} />
        </div>
      );
    }
    if (!canSave || showForm) return null;
    return (
      <Button
        ref={opener}
        variant="secondary"
        size="sm"
        aria-label={`Add ${name} key`}
        onClick={() => setAdding(true)}
      >
        Add key
      </Button>
    );
  };

  return (
    <div>
      <SettingsRow
        title={listed ? name : `${name} key`}
        description={
          listed
            ? listedDescription(provider, settings)
            : aloneDescription(settings)
        }
        control={
          settings === undefined && roomForPause ? <div aria-hidden className="h-7 w-28" /> : controls()
        }
        /* With Pause there are too many buttons to share a phone's width. */
        stackOnPhone={roomForPause}
      >
        {showForm && (
          <div ref={replacing || adding ? reveal : undefined}>
            <KeyForm
              provider={provider}
              onSave={save}
              onCancel={working || adding ? cancel : undefined}
              submitLabel={key ? "Replace key" : "Save key"}
              inputRef={inputRef}
            />
            <p className="mt-3 text-xs/5 text-muted-foreground">
              Your key is encrypted. Once it&apos;s saved, we only show its last
              four characters.{" "}
              {!listed && (
                <KeyPageLink keysPage={keysPage}>
                  {`Get a key at ${keysPage}`}
                </KeyPageLink>
              )}
            </p>
          </div>
        )}
      </SettingsRow>
      {settings?.canPause && key && (
        <ChangeAnnouncement text={`Your ${name} key is ${paused ? "paused" : "on"}.`} />
      )}
    </div>
  );
}
