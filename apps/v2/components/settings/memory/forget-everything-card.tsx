"use client";

import { useState } from "react";
import { useAction } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";
import { SettingsCard, SettingsRow } from "../settings-rows";

/* The one memory action there's no undoing, so it gets a real dialog rather
   than the arm-and-tap trash the per-row removals use. */
export function ForgetEverythingCard({
  onCleared,
}: {
  onCleared: () => void;
}) {
  const forgetEverything = useAction(api.userMemory.forgetEverything);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const wipe = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { memories, documents } = await forgetEverything({});
      onCleared();
      showToast(
        memories + documents > 0
          ? `Deleted ${memories} ${memories === 1 ? "memory" : "memories"} and what FES AI read from ${documents} ${documents === 1 ? "chat" : "chats"}.`
          : "There was nothing to delete.",
      );
    } catch (error) {
      showToast(errorText(error, "Couldn't delete your memories. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsCard>
        <SettingsRow
          title="Delete all memories"
          description="Deletes everything FES AI remembers about you. It doesn't delete your chats."
          control={
            <Button
              variant="destructive"
              size="sm"
              className="min-w-[92px]"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              {busy ? <Spinner /> : "Delete all"}
            </Button>
          }
        />
      </SettingsCard>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Delete all memories?"
        message="This deletes everything FES AI remembers about you, and what it read from your chats. The chats themselves stay. You can't undo this."
        confirmLabel="Delete all"
        destructive
        onConfirm={() => void wipe()}
      />
    </>
  );
}
