"use client";

import { useState, type FormEvent } from "react";
import {
  IconAlertTriangle,
  IconAlertTriangleFilled,
  IconCheck,
  IconExternalLink,
  IconKeyFilled,
} from "@tabler/icons-react";
import type { ModelKeyView } from "@whirl/backend/convex/modelKeys/manage";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText } from "@/lib/integrations-data";
import { useModelKey } from "@/lib/model-key";
import { formatRelative } from "@/lib/relative-time";
import { SITE_NAME } from "@/lib/site";
import { showToast } from "@/lib/toasts";
import { ArmRemoveButton } from "./arm-remove-button";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "./settings-rows";

const KEYS_URL = "https://openrouter.ai/keys";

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
  submitLabel,
}: {
  onSave: (apiKey: string) => Promise<unknown>;
  submitLabel: string;
}) {
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await onSave(value);
      setValue("");
    } catch (cause) {
      setError(errorText(cause, "Couldn't save that key. Try again?"));
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <div className="flex flex-wrap gap-2">
        <Input
          type="password"
          aria-label="OpenRouter API key"
          placeholder="sk-or-…"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="min-w-48 flex-1 font-mono text-xs"
          disabled={pending}
        />
        <Button
          type="submit"
          variant="secondary"
          disabled={pending || !value.trim()}
        >
          {pending ? "Checking…" : submitLabel}
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs leading-relaxed text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/* Settings > Models: the user's own OpenRouter key. Every chat runs on it
   when it works; the deployment's shared key (if any) covers the rest. */
export function ModelKeyCard() {
  const { settings, saveKey, recheckKey, removeKey } = useModelKey();
  const [checking, setChecking] = useState(false);
  const key = settings?.key ?? null;

  const recheck = async () => {
    setChecking(true);
    try {
      await recheckKey();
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
        ? "This deployment can't store model keys yet. Its admin needs to set MODEL_KEY_ENCRYPTION_KEY."
        : key
          ? statusLine(key)
          : settings.deploymentKey
            ? "Optional. Chats use this deployment's shared key until you add your own."
            : "Add your key to start chatting. Every model runs on your OpenRouter account.";

  return (
    <section className="mb-8">
      <SettingsGroupHeader
        title="Your model key"
        description={`${SITE_NAME} reaches every model through OpenRouter. Your key is encrypted and never shown again after you save it.`}
      />
      <SettingsCard>
        <SettingsRow
          icon={IconKeyFilled}
          title="OpenRouter key"
          description={description}
          control={
            key && (
              <div className="flex items-center gap-1">
                {key.status !== "valid" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={checking}
                    onClick={recheck}
                  >
                    {checking ? "Checking…" : "Check again"}
                  </Button>
                )}
                <ArmRemoveButton label="OpenRouter key" onRemove={remove} />
              </div>
            )
          }
        >
          {settings?.canStore && key?.status !== "valid" && (
            <>
              <KeyForm
                onSave={saveKey}
                submitLabel={key ? "Replace key" : "Save key"}
              />
              <a
                href={KEYS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                Get a key at openrouter.ai/keys
                <IconExternalLink size={12} />
              </a>
            </>
          )}
        </SettingsRow>
      </SettingsCard>
    </section>
  );
}
