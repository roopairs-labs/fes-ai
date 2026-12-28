"use client";

import { useSyncExternalStore } from "react";

/* Tiny module-level toast store (mirrors the main app's data/toasts.ts).
   Deletes are "pending" here for the undo window: the thread is hidden
   from useThreads immediately, and the real (hard) Convex delete only
   runs when the timer commits. The server hears about it at the start, so a
   tab that goes away before then can't bring the thread back, and about Undo,
   so another tab with the same thread on its own timer can't take it. */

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
/* An answer sooner than this shows only "Deleted", without a flicker first. */
const DELETING_AFTER_MS = 400;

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
  deletingMessage = "Deleting…",
  start,
  restore = nothing,
  commit,
  errorMessage = "Couldn't delete that. Try again.",
  restoredMessage = "That was brought back in another tab.",
  restoreErrorMessage = "Couldn't bring that back.",
}: {
  id: string;
  /** Says it's deleted, so it waits until the server knows. */
  message: string;
  /** Says it's on its way, when the server takes a while. */
  deletingMessage?: string;
  /** Tells the server at once. False when it was brought back elsewhere since. */
  start?: () => Promise<unknown>;
  /** Tells the server about Undo. */
  restore?: () => Promise<unknown>;
  commit: () => Promise<unknown>;
  errorMessage?: string;
  restoredMessage?: string;
  restoreErrorMessage?: string;
}) {
  stopDelete(id);

  const toastId = nextId++;
  const show = (message: string) => {
    const toast: Toast = {
      id: toastId,
      message,
      kind: "delete",
      action: { label: "Undo", onAction: () => undoDelete(id) },
    };
    toasts = toasts.some((shown) => shown.id === toastId)
      ? toasts.map((shown) => (shown.id === toastId ? toast : shown))
      : [...toasts, toast];
    emit();
  };

  const finish = () => {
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
  };

  /* Undo gets its whole time from when the toast says it's deleted. */
  const countDown = () => {
    show(message);
    return startTimer(finish, UNDO_WINDOW_MS);
  };

  if (!start) {
    pending.set(id, { timer: countDown(), toastId, restore, restoreErrorMessage });
    emit();
    return;
  }

  const timer = setTimeout(() => show(deletingMessage), DELETING_AFTER_MS);
  const entry = { timer, toastId, restore, restoreErrorMessage };
  pending.set(id, entry);
  emit();

  const giveUp = (reason: string) => {
    stopDelete(id);
    showToast(reason);
  };
  /* Undone or asked for again before the answer: that one's answer counts. */
  const ifStillOn = (settle: () => void) => {
    if (pending.get(id) === entry) settle();
  };
  start().then(
    (started) =>
      ifStillOn(() => {
        if (started === false) return giveUp(restoredMessage);
        clearInterval(entry.timer);
        entry.timer = countDown();
      }),
    () => ifStillOn(() => giveUp(errorMessage)),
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
