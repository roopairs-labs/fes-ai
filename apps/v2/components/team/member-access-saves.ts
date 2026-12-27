import { SAVE_ERROR } from "./member-access-model";

/* Access saves still on their way, outliving the dialog that started them.
   Closing and reopening the same person's dialog finds the save, shows it
   as saving and blocks a second click on that module. A failure nobody is
   watching (the dialog is closed) goes to `onUnwatchedFailure`, so closing
   early never swallows an error. Every entry leaves the map when its save
   settles, so nothing piles up in a long-open tab.

   No React and no Convex imports, so bun tests run it directly. */

export type PendingSave = { enabled: boolean; result: Promise<string | undefined> };
type Entry = PendingSave & { watchers: number };

const pending = new Map<string, Entry>();

export function pendingSave(key: string): PendingSave | undefined {
  return pending.get(key);
}

/** Runs one save unless one for this key is already on its way (then
 *  undefined). `run` resolves to failure text, or undefined on success. */
export function runSave(
  key: string,
  enabled: boolean,
  run: () => Promise<string | undefined>,
  onUnwatchedFailure: (failure: string) => void,
): PendingSave | undefined {
  if (pending.has(key)) return undefined;
  const entry: Entry = { enabled, watchers: 0, result: run().catch(() => SAVE_ERROR) };
  pending.set(key, entry);
  /* Registered before any watcher, so it sees who is still watching when
     the result lands. */
  void entry.result.then((failure) => {
    pending.delete(key);
    // Global toasts can outlive sign-out. Only the scoped dialog gets details.
    if (failure && entry.watchers === 0) {
      onUnwatchedFailure("An access change didn't save. Check Settings > Members before trying again.");
    }
  });
  return entry;
}

/** Follows a save from `runSave` or `pendingSave`, even one that has just
 *  settled; `onDone` fires only if still watching. Returns the stop. */
export function watchSave(save: PendingSave, onDone: (failure: string | undefined) => void): () => void {
  const entry = save as Entry;
  entry.watchers += 1;
  let watching = true;
  void entry.result.then((failure) => {
    if (watching) onDone(failure);
  });
  return () => {
    if (!watching) return;
    watching = false;
    entry.watchers -= 1;
  };
}
