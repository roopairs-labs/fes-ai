"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { teamErrorText } from "@/lib/team-access";
import { OfflineNote } from "./offline-note";

/** For someone we approved whose invite ran out, was cancelled, or went to an
 *  address they have changed since. We still have what they told us, so asking
 *  again takes one press. */
export function InviteEnded({
  onAskAgain,
  offline = false,
}: {
  onAskAgain: () => Promise<unknown>;
  /** The connection is down. What's sent waits, and goes when it's back. */
  offline?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAskAgain();
    } catch (err) {
      setError(teamErrorText(err, "Couldn't send that. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="text-center">
      <h1 className="text-xl font-semibold tracking-tight">Your invite can&apos;t be used any more</h1>
      <p className="mt-2 text-sm text-balance text-muted-foreground">
        It ran out, was cancelled, or went to an email you&apos;ve changed since. You can ask for a new one without
        filling in the form again.
      </p>
      <Button
        focusableWhenDisabled
        disabled={busy}
        onClick={() => void ask()}
        className="mt-5 h-10 w-full data-disabled:pointer-events-none data-disabled:opacity-50"
      >
        {busy ? "Sending" : "Ask for a new invite"}
      </Button>
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      )}
      <OfflineNote shown={busy && offline}>
        You&apos;re offline. Your request will go through when you&apos;re back online.
      </OfflineNote>
    </div>
  );
}
