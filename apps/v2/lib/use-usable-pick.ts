"use client";

import { useEffect } from "react";

import { setModelNotice } from "@/lib/model-notice";
import { isSavedPick, rememberKeyPick, wasKeyPick, type SetModelPref } from "@/lib/model-pref";
import {
  DEFAULT_MODEL_KEY,
  FREE_MODEL_KEY,
  defaultModelFor,
  isCustomModelKey,
} from "@/lib/models";
import { lostPickNotice } from "@/lib/own-models";
import { showToast } from "@/lib/toasts";
import type { useComposerLineup } from "@/lib/use-composer-lineup";

/* Keeps the composer's pick to something that can answer. None of these writes
   is the person choosing, and none of them touches a message already sent.

   A locked chat's restriction is per-thread, not per-preference: the pick stays
   where the user left it and the send path clamps instead, so leaving the locked
   chat doesn't leave them on a model they never chose. */

export function useUsablePick({
  value,
  onValueChange,
  lineup: { allModels, own, isPaid, locked, freeTier },
  isLockedChat,
}: {
  value: string;
  onValueChange: SetModelPref;
  lineup: ReturnType<typeof useComposerLineup>;
  isLockedChat: boolean;
}) {
  useEffect(() => {
    if (own.keyed.includes(value)) rememberKeyPick(value);
  }, [value, own.keyed]);

  useEffect(() => {
    if (isLockedChat || isPaid === null) return;
    const nameOf = (key: string) => allModels.find((model) => model.key === key)?.name ?? key;
    const fallback = defaultModelFor(isPaid);
    /* Only the server's answer can say a pick is gone: a slow page keeps it. */
    const notice = own.loaded
      ? lostPickNotice({
          pick: value,
          own,
          wasOnKey: wasKeyPick(value),
          blocked: freeTier !== null || (isPaid === false && locked(value)),
          pickName: nameOf(value),
          fallbackName: nameOf(freeTier?.modelKey ?? fallback),
        })
      : null;
    if (notice) {
      /* A saved pick is replaced. One that came with the chat leaves the saved
         one alone. */
      const saved = isSavedPick(value);
      onValueChange(fallback, { explicit: saved });
      setModelNotice(notice);
      if (saved) showToast(notice);
      return;
    }

    /* A free user parked on a locked tier (the paid default, or one the admin
       just restricted) drops to Free; a paid user with Free persisted rides Auto
       instead, since Free is the one tier they've outgrown. A catalog model may
       yet turn out to be on their own key. */
    const arranged = { explicit: false };
    if (isPaid === false && locked(value)) {
      if (own.loaded || !isCustomModelKey(value)) onValueChange(FREE_MODEL_KEY, arranged);
    } else if (isPaid === true && value === FREE_MODEL_KEY) {
      onValueChange(DEFAULT_MODEL_KEY, arranged);
    }
  }, [allModels, own, isPaid, locked, freeTier, value, onValueChange, isLockedChat]);
}
