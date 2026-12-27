"use client";

import { useSyncExternalStore } from "react";

import { keepUnsentDeletes, readUnsentDeletes } from "./unsent-deletes";

/* Tiny module-level toast store (mirrors the main app's data/toasts.ts).
   Deletes are "pending" here for the undo window: the thread is hidden
   from useThreads immediately, and the real (hard) Convex delete only
   runs when the timer commits, or sooner if the page goes away. Undo
   cancels the timer — the server never hears about it. */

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
/* The earliest sign of leaving that each browser gives: iPhones have no
   `beforeunload`. */
const LEAVING = ["beforeunload", "pagehide"];

let nextId = 1;
let toasts: Toast[] = [];
const pending = new Map<
  string,
  {
    timer: ReturnType<typeof startTimer>;
    toastId: number;
    /** Deletes it now, and resolves once that has been answered. */
    send: () => Promise<void>;
  }
>();
let pendingIds: ReadonlySet<string> = new Set();
/** Whose deletes these are, once `resumeDeletes` has said so. */
let person: string | null = null;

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

/* Hide `id` now, show an undoable toast, and hard-commit after the window
   passes untouched. Re-requesting the same id restarts its window. Without a
   `message` there is no Undo, and it commits at once. */
export function requestDelete({
  id,
  message,
  commit,
  errorMessage = "Couldn't delete that. Try again.",
}: {
  id: string;
  message?: string;
  commit: () => Promise<unknown>;
  errorMessage?: string;
}) {
  const existing = pending.get(id);
  if (existing) {
    clearInterval(existing.timer);
    toasts = toasts.filter((toast) => toast.id !== existing.toastId);
    forget(id);
  }

  const toastId = nextId++;
  let answered: Promise<void> | undefined;
  const send = () => {
    /* The undo affordance can leave now, but the deletion tombstone cannot.
       Keep the row filtered until the mutation settles so stale query data
       never gets one render in which to put it back. */
    answered ??= new Promise((resolve) => {
      clearInterval(timer);
      dismissToast(toastId);
      resolve(commit());
    }).then(
      () => {
        forget(id);
        emit();
      },
      () => {
        forget(id);
        showToast(errorMessage);
      },
    );
    return answered;
  };
  const timer = startTimer(send, UNDO_WINDOW_MS);
  pending.set(id, { timer, toastId, send });
  /* Added here and not on load, so that Convex's own listener comes first: it
     asks "Leave site?" when something is already on its way. */
  for (const sign of LEAVING) window.addEventListener(sign, leave);
  if (message === undefined) return void send();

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
}

export function undoDelete(id: string) {
  const entry = pending.get(id);
  if (!entry) return;
  clearInterval(entry.timer);
  forget(id);
  dismissToast(entry.toastId);
}

/** Sends every delete still waiting for Undo, and resolves once each has been
 *  answered. One that fails says so in its own toast. */
export async function sendPendingDeletes(): Promise<void> {
  await Promise.all([...pending.values()].map(({ send }) => send()));
}

/** Sends again what this person's last visit was left on. */
export function resumeDeletes({
  userId,
  commit,
  errorMessage,
}: {
  userId: string;
  commit: (id: string) => Promise<unknown>;
  errorMessage: string;
}) {
  person = userId;
  for (const id of readUnsentDeletes(userId)) {
    if (!pending.has(id)) requestDelete({ id, commit: () => commit(id), errorMessage });
  }
}

function leave() {
  if (person) keepUnsentDeletes(person, [...readUnsentDeletes(person), ...pending.keys()]);
  void sendPendingDeletes();
}

function forget(id: string) {
  pending.delete(id);
  if (person) keepUnsentDeletes(person, readUnsentDeletes(person).filter((unsent) => unsent !== id));
  if (pending.size > 0) return;
  for (const sign of LEAVING) window.removeEventListener(sign, leave);
}
