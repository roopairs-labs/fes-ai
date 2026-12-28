"use client";

import { useSyncExternalStore } from "react";

/* Tiny module-level toast store (mirrors the main app's data/toasts.ts).
   Deletes are "pending" here for the undo window: the thread is hidden
   from useThreads immediately, and the real (hard) Convex delete only
   runs when the timer commits. Another tab can have the same thread on its
   own timer, so Undo has to reach the server too: `start` and `restore`. */

export type Toast = {
  id: number;
  message: string;
  action?: { label: string; onAction: () => void };
  kind?: "delete" | "update";
};

/* A deleted chat has no other way back, and 20 seconds is what WCAG 2.2.1
   gives someone to take one simple action. */
const UNDO_WINDOW_MS = 20_000;
const TICK_MS = 1_000;

let nextId = 1;
let toasts: Toast[] = [];
const pending = new Map<
  string,
  {
    timer: ReturnType<typeof startTimer>;
    toastId: number;
    restore: () => Promise<unknown>;
    restoreErrorMessage: string;
  }
>();
let pendingIds: ReadonlySet<string> = new Set();

const listeners = new Set<() => void>();
const EMPTY_TOASTS: Toast[] = [];
const EMPTY_IDS: ReadonlySet<string> = new Set();

function emit() {
  pendingIds = new Set(pending.keys());
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    subscribe,
    () => toasts,
    () => EMPTY_TOASTS,
  );
}

/* Ids (thread ids, etc.) currently hidden while their delete toast ticks. */
export function usePendingDeleteIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribe,
    () => pendingIds,
    () => EMPTY_IDS,
  );
}

const holds = new Set<() => boolean>();

/* No toast's time runs while `isHeld` says someone is on one. It is asked on
   every tick rather than told by events: a toast removed from under the
   pointer or the focus reports no leave or blur, and a hold left behind would
   stop every later delete. */
export function holdToastsWhile(isHeld: () => boolean) {
  holds.add(isHeld);
  return () => {
    holds.delete(isHeld);
  };
}

/* Counts the time that passed, not the ticks: browsers slow the timers of a
   hidden tab, and Safari goes down to one tick in 20 seconds or more. */
function startTimer(onTimeUp: () => void, ms: number) {
  let left = ms;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const passed = now - last;
    last = now;
    if ([...holds].some((isHeld) => isHeld())) return;
    left -= passed;
    if (left > 0) return;
    clearInterval(timer);
    onTimeUp();
  }, TICK_MS);
  return timer;
}

/* Fire-and-forget a mutation, surfacing failures as a toast. */
export function runMutation(promise: Promise<unknown>) {
  void promise.catch(() => showToast("Something went wrong. Try again?"));
}

export function dismissToast(toastId: number) {
  toasts = toasts.filter((toast) => toast.id !== toastId);
  emit();
}

/* Five seconds for up to 40 characters, and the same pace for a longer one. */
export function showToast(
  message: string,
  durationMs = Math.max(5_000, message.length * 125),
) {
  const id = nextId++;
  toasts = [...toasts, { id, message }];
  emit();
  startTimer(() => dismissToast(id), durationMs);
}

let updateToastId: number | null = null;
export function showUpdateToast(reload: () => void) {
  if (updateToastId !== null) return;
  const id = nextId++;
  updateToastId = id;
  toasts = [
    ...toasts,
    {
      id,
      message: "A new version is available",
      kind: "update",
      action: { label: "Refresh", onAction: reload },
    },
  ];
  emit();
}

/* The deployment feed can briefly lag a freshly loaded client. Clearing the
   update toast when the versions converge makes that hand-off self-healing,
   and resetting the id allows a later real deployment to prompt again. */
export function dismissUpdateToast() {
  if (updateToastId === null) return;
  const id = updateToastId;
  updateToastId = null;
  dismissToast(id);
}

const nothing = async () => {};

/* Hide `id` now, show an undoable toast, and hard-commit after the window
   passes untouched. Re-requesting the same id restarts its window. */
export function requestDelete({
  id,
  message,
  start = nothing,
  restore = nothing,
  commit,
  errorMessage = "Couldn't delete that. Try again.",
  restoredMessage = "That was brought back in another tab.",
  restoreErrorMessage = "Couldn't bring that back.",
}: {
  id: string;
  message: string;
  /** Tells the server at once. False when it was brought back elsewhere since. */
  start?: () => Promise<unknown>;
  /** Tells the server about Undo. */
  restore?: () => Promise<unknown>;
  commit: () => Promise<unknown>;
  errorMessage?: string;
  restoredMessage?: string;
  restoreErrorMessage?: string;
}) {
  const existing = pending.get(id);
  if (existing) {
    clearInterval(existing.timer);
    toasts = toasts.filter((toast) => toast.id !== existing.toastId);
    pending.delete(id);
  }

  const toastId = nextId++;
  const timer = startTimer(() => {
    /* The undo affordance can leave now, but the deletion tombstone cannot.
       Keep the row filtered until the mutation settles so stale query data
       never gets one render in which to put it back. */
    dismissToast(toastId);
    void Promise.resolve()
      .then(commit)
      .then(
        () => {
          pending.delete(id);
          emit();
        },
        () => {
          pending.delete(id);
          showToast(errorMessage);
        },
      );
  }, UNDO_WINDOW_MS);
  pending.set(id, { timer, toastId, restore, restoreErrorMessage });

  toasts = [
    ...toasts,
    {
      id: toastId,
      message,
      kind: "delete",
      action: { label: "Undo", onAction: () => undoDelete(id) },
    },
  ];
  emit();

  const giveUp = (reason: string) => {
    /* Undone or asked for again since: that one's answer counts. */
    if (pending.get(id)?.toastId !== toastId) return;
    stopDelete(id);
    showToast(reason);
  };
  start().then(
    (started) => {
      if (started === false) giveUp(restoredMessage);
    },
    () => giveUp(errorMessage),
  );
}

/* Shows `id` again and takes its toast away. */
function stopDelete(id: string) {
  const entry = pending.get(id);
  if (!entry) return;
  clearInterval(entry.timer);
  pending.delete(id);
  dismissToast(entry.toastId);
  return entry;
}

export function undoDelete(id: string) {
  const entry = stopDelete(id);
  entry?.restore().catch(() => showToast(entry.restoreErrorMessage));
}
