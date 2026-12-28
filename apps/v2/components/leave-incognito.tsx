"use client";

import { useEffect, useState } from "react";

import { useIncognitoActions, useIncognitoState } from "@/lib/incognito";
import { useView } from "@/lib/view";
import { ConfirmDialog } from "./confirm-dialog";

/** Leaving deletes the chat, so every way out of one asks this first. */
export function LeaveIncognitoQuestion({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Leave incognito?"
      message="Leaving deletes this chat, and you can't get it back."
      confirmLabel="Leave and delete"
      destructive
      onConfirm={onConfirm}
    />
  );
}

/** Asks when the address leads from an incognito chat to a saved one: with
 *  Back, or from History, Search or the menu. The address goes back to the
 *  incognito chat's until there is an answer. */
export function LeaveIncognito({ to }: { to: string | null }) {
  const { enabled, threadId, firstSend } = useIncognitoState();
  const isEmpty = threadId === null && firstSend === null;
  const { leave } = useIncognitoActions();
  const { openHome, openThread } = useView();
  const [asking, setAsking] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || to === null) return;
    if (isEmpty) {
      leave();
      return;
    }
    setDestination(to);
    setAsking(true);
    openHome();
  }, [enabled, isEmpty, to, leave, openHome]);

  return (
    <LeaveIncognitoQuestion
      open={asking}
      onOpenChange={setAsking}
      onConfirm={() => {
        leave();
        if (destination) openThread(destination);
      }}
    />
  );
}
