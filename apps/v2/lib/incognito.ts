"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { clearPendingSend } from "./messages";
import { showToast } from "./toasts";

/* Incognito: an ephemeral chat that never touches the sidebar, the URL,
   or any localStorage cache. A thread row does exist server-side (the
   stream needs somewhere to land) but it's flagged `incognito` — hidden
   from listings, memory, and search — and hard-purged the moment you
   leave. State is a module-level store (mirrors lib/toasts.ts), and
   deliberately NOT persisted: a reload drops it, and the janitor sweep
   on the next load deletes whatever thread that reload orphaned. */

export type IncognitoState = {
  enabled: boolean;
  /** The ephemeral thread backing this session — latched on first send,
   *  never surfaced in the URL. */
  threadId: string | null;
  /** The first message from the press of Send until its thread exists: there
   *  is a chat to lose, but nothing to show for it yet. */
  firstSend: { onLeft?: () => void } | null;
};

const OFF: IncognitoState = { enabled: false, threadId: null, firstSend: null };
const EMPTY: IncognitoState = { ...OFF, enabled: true };

let state: IncognitoState = OFF;
const listeners = new Set<() => void>();

function set(next: IncognitoState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useIncognitoState(): IncognitoState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => OFF,
  );
}

/** First send latches the freshly created thread; later sends reuse it. */
/** Marks an empty chat's first message as on its way while it's still waiting
 *  to be sent, say for an upload. `onLeft` runs if the chat is left before
 *  its thread exists. Returns how to take the mark back should the message
 *  never go, or null when there's nothing to mark. */
export function holdFirstSend(onLeft: () => void) {
  if (!state.enabled || state.threadId !== null || state.firstSend) return null;
  const firstSend = { onLeft };
  set({ ...EMPTY, firstSend });
  return () => {
    if (state.firstSend === firstSend) set(EMPTY);
  };
}

/** First send latches the freshly created thread; later sends reuse it. */
export function latchIncognitoThread(threadId: string) {
  if (state.enabled && state.threadId === null) {
    set({ ...EMPTY, threadId });
    holdOpen(threadId);
  }
}

const OPEN_CHAT = "fes-incognito:";

/* Every tab sweeps on load, so an open chat holds a Web Lock that says
   it's in use. The browser lets go of it when the tab closes, reloads or
   crashes, and only then is the chat fair game. */
function holdOpen(threadId: string) {
  navigator.locks
    ?.request(OPEN_CHAT + threadId, () => chatClosed(threadId))
    .catch(() => {});
}

/** Settles once this tab has moved on from the chat. */
function chatClosed(threadId: string) {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (state.threadId === threadId) return;
      stop();
      resolve();
    };
    const stop = subscribe(check);
    check();
  });
}

/** The incognito chats open in this browser, this tab's included. */
export async function openIncognitoChats() {
  const locks = await navigator.locks?.query();
  return (locks?.held ?? []).flatMap(({ name }) =>
    name?.startsWith(OPEN_CHAT)
      ? [name.slice(OPEN_CHAT.length) as Id<"threads">]
      : [],
  );
}

/* A sweep asks the browser which chats are open, then deletes the rest. A
   chat started in between isn't on that list, so a first message waits. */
let sweeping: Promise<void> = Promise.resolve();

/** Settles once no sweep is under way. */
export const sweepsDone = () => sweeping;

/** Deletes the incognito chats that no open tab is using. */
export function useIncognitoSweep() {
  const purge = useMutation(api.threads.purgeIncognito);
  return useCallback(() => {
    const sweep = openIncognitoChats().then((keep) => purge({ keep }));
    sweeping = Promise.allSettled([sweeping, sweep]).then(() => {});
    return sweep;
  }, [purge]);
}

export function useIncognitoActions() {
  const purge = useMutation(api.threads.purgeIncognito);
  const sweep = useIncognitoSweep();

  const enter = useCallback(() => {
    set(EMPTY);
    /* Clean slate: sweep anything a crashed session left behind. Best
       effort — the load-time janitor catches whatever this misses. */
    void sweep().catch(() => {});
  }, [sweep]);

  const deleteChat = useCallback(
    (threadId: string) => {
      clearPendingSend(threadId);
      void purge({ threadId: threadId as Id<"threads"> }).catch(() =>
        showToast("Couldn't delete the incognito chat. FES AI will delete it on your next visit."),
      );
    },
    [purge],
  );

  const leave = useCallback(() => {
    const { threadId, firstSend } = state;
    set(OFF);
    firstSend?.onLeft?.();
    if (threadId) deleteChat(threadId);
  }, [deleteChat]);

  /** Sends the first message. A chat left while it was on its way is deleted
   *  as soon as it exists. */
  const start = useCallback(
    async (send: () => Promise<string>) => {
      const firstSend = state.firstSend ?? {};
      set({ ...EMPTY, firstSend });
      try {
        await sweepsDone();
        /* Left during that wait: nothing has gone out, so nothing does. */
        if (state.firstSend !== firstSend) return;
        const threadId = await send();
        if (state.firstSend === firstSend) latchIncognitoThread(threadId);
        else deleteChat(threadId);
      } catch (error) {
        if (state.firstSend === firstSend) set(EMPTY);
        throw error;
      }
    },
    [deleteChat],
  );

  return { enter, leave, start };
}
