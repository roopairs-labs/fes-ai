"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { saveKeys } from "@/lib/integration-connect";
import type { IntegrationItem } from "@/lib/integration-list";
import { errorText } from "@/lib/integrations-data";
import { useMcpServers } from "@/lib/mcp-servers";
import { showToast } from "@/lib/toasts";
import { useLatched } from "@/lib/use-latched";

/* Pasting the keys for an app that has no sign-in page, the first time or as
   a replacement. The app has to accept them before they are saved. */

export function KeyDialog({ item, onClose }: { item: IntegrationItem | null; onClose: () => void }) {
  const shown = useLatched(item);
  const [saving, setSaving] = useState(false);
  if (!shown?.keys) return null;
  const replacing = Boolean(shown.connection);
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="p-5">
        <DialogHeader>
          <DialogTitle>
            {replacing ? `Replace the keys for ${shown.name}` : `Connect ${shown.name}`}
          </DialogTitle>
          <DialogDescription>
            Paste the keys from your {shown.name} account. {shown.keys.help}
          </DialogDescription>
        </DialogHeader>
        <KeyForm
          name={shown.name}
          keys={shown.keys}
          serverId={shown.connection?.serverId}
          saving={saving}
          onSaving={setSaving}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

function KeyForm({
  name,
  keys,
  serverId,
  saving,
  onSaving,
  onClose,
}: {
  name: string;
  keys: NonNullable<IntegrationItem["keys"]>;
  serverId?: NonNullable<IntegrationItem["connection"]>["serverId"];
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onClose: () => void;
}) {
  const { testConnection, addServer, updateServer } = useMcpServers();
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const headers = keys.fields.map(({ key }) => ({ key, value: (values[key] ?? "").trim() }));

  const save = async () => {
    if (headers.some(({ value }) => !value)) {
      setError("Fill in every field first.");
      return;
    }
    onSaving(true);
    setError(null);
    try {
      const refused = await saveKeys(
        { name, url: keys.url, serverId, headers },
        { testConnection, addServer, updateServer },
      );
      if (refused === null) {
        showToast(`${name} connected.`);
        onClose();
      } else {
        setError(`${name} didn't connect, so nothing was saved. Check the keys, or try again later. (${refused})`);
      }
    } catch (cause) {
      setError(errorText(cause, "Couldn't save the keys. Try again."));
    } finally {
      onSaving(false);
    }
  };

  return (
    <form
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {keys.fields.map((field) => (
        <label key={field.key} className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{field.label}</span>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            disabled={saving}
            value={values[field.key] ?? ""}
            onChange={(event) => {
              setError(null);
              setValues((current) => ({ ...current, [field.key]: event.target.value }));
            }}
          />
        </label>
      ))}
      {error && (
        <p role="alert" className="text-[12.5px]/5 break-words text-destructive">
          {error}
        </p>
      )}
      <p className="text-[12px]/4 text-muted-foreground">
        Stored encrypted. Nobody can read them back, including you.
      </p>
      <div className="mt-1 flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving} className="min-w-[92px]">
          {saving ? <Spinner /> : serverId ? "Save keys" : "Connect"}
        </Button>
      </div>
    </form>
  );
}
