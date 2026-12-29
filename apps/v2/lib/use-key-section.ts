"use client";

import { useState, useSyncExternalStore } from "react";

import { modelKeyNeedsPerson, useModelKey } from "@/lib/model-key";
import { MODEL_KEY_HASH } from "@/lib/settings-sections";

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

const isLinked = () => window.location.hash === MODEL_KEY_HASH;

/* Where Settings > Models keeps the OpenRouter key: under Advanced, or in
   "Your API keys" where other providers are switched on too. It starts closed
   because most people never need it. It opens by itself when a link asked for
   the key (useView's openModelKey), or when chat is stuck until this person
   does something about theirs. */
export function useKeySection() {
  const { settings, failed, retry } = useModelKey();
  const linked = useSyncExternalStore(subscribe, isLinked, () => false);
  const [section, setSection] = useState<{
    open: boolean;
    /** Opened to get to the key, so go to it once it's there. */
    goToKey: boolean;
  } | null>(null);

  /* Decided once, then left to the person: a key that starts working again
     mustn't fold the section away while they're reading it. */
  const wanted = linked || (settings && modelKeyNeedsPerson(settings));
  if (section === null && (settings || failed) && wanted)
    setSection({ open: true, goToKey: linked });

  return {
    key: settings?.key ?? null,
    workspaceOff: settings?.workspaceOff === true,
    providers: settings?.providers,
    failed,
    retry,
    open: section?.open ?? false,
    goToKey: section?.goToKey ?? false,
    setOpen: (open: boolean) => setSection({ open, goToKey: false }),
    openAtKey: () => setSection({ open: true, goToKey: true }),
  };
}
