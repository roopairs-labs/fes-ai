/* Pure helpers behind the paginated sidebar, transcript and admin lists
   (docs/fes/convex-standard.md R1). Kept free of React and the Convex
   client so they can be unit tested on their own. */

/** One page as a Convex `.paginate()` query returns it. */
export type PageOf<T> = {
  page: T[];
  isDone: boolean;
  continueCursor: string;
  splitCursor?: string | null;
  pageStatus?: "SplitRecommended" | "SplitRequired" | null;
};

/** The slice of Convex's OptimisticLocalStore these helpers touch. */
export type PagedStore<Args, T> = {
  getAllQueries(query: unknown): Array<{ args: Args; value: PageOf<T> | undefined }>;
  setQuery(query: unknown, args: Args, value: PageOf<T> | undefined): void;
};

/**
 * Rewrite every loaded page of a paginated query in an optimistic update.
 * `usePaginatedQuery` keeps one subscription per page (each with its own
 * cursor and id), so a patch has to reach all of them, not one `{}` key.
 */
export function updateLoadedPages<Args, T>(
  store: PagedStore<Args, T>,
  query: unknown,
  matches: (args: Args) => boolean,
  update: (page: T[]) => T[],
) {
  for (const { args, value } of store.getAllQueries(query)) {
    if (value === undefined || !matches(args)) continue;
    store.setQuery(query, args, { ...value, page: update(value.page) });
  }
}

/** Every row currently loaded across a paginated query's pages. */
export function loadedRows<Args, T>(
  store: PagedStore<Args, T>,
  query: unknown,
  matches: (args: Args) => boolean,
): T[] {
  const rows: T[] = [];
  for (const { args, value } of store.getAllQueries(query)) {
    if (value !== undefined && matches(args)) rows.push(...value.page);
  }
  return rows;
}

/**
 * Sidebar rows: the loaded pages plus the pinned list and any single rows
 * (the open thread) the pages haven't reached yet, one row per id. A paged
 * row wins a tie; it is the same document either way.
 */
export function mergeThreadRows<T extends { id: string }>(
  paged: readonly T[],
  ...extras: ReadonlyArray<readonly T[] | undefined>
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const list of [paged, ...extras]) {
    for (const row of list ?? []) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
}

/**
 * The transcript query pages newest first (so the first page is the live
 * tail); the screen reads oldest first.
 */
export function inReadingOrder<T>(newestFirst: readonly T[]): T[] {
  return [...newestFirst].reverse();
}

/**
 * Drop everything after a rollback checkpoint from loaded transcript pages.
 * Rows that share the checkpoint's timestamp stay: a send writes the user
 * row and its assistant reply in one mutation, so they come before it.
 */
export function keepThroughCheckpoint<T extends { createdAt: number }>(
  page: T[],
  checkpointCreatedAt: number,
): T[] {
  return page.filter((message) => message.createdAt <= checkpointCreatedAt);
}

/**
 * Whether the sidebar should ask the server for its next page: the local
 * window is about to run past what is loaded, and the server has more.
 */
export function shouldLoadMoreThreads(
  shown: number,
  loaded: number,
  windowStep: number,
  canLoadMore: boolean,
): boolean {
  return canLoadMore && shown + windowStep >= loaded;
}

/* Files pill rows (lib/thread-attachments.ts). */
export type ThreadAttachment = {
  id: string;
  name: string;
  type: string;
  url: string;
};

export type RawAttachment = {
  id?: string;
  name?: string;
  type?: string;
  url?: string;
};

/** One entry per attachment id, first sighting wins, url required. */
export function mergeAttachments(
  ...lists: ReadonlyArray<readonly RawAttachment[]>
): ThreadAttachment[] {
  const seen = new Set<string>();
  const out: ThreadAttachment[] = [];
  for (const list of lists) {
    for (const attachment of list) {
      if (!attachment.id || !attachment.url || seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      out.push({
        id: attachment.id,
        name: attachment.name ?? "File",
        type: attachment.type ?? "",
        url: attachment.url,
      });
    }
  }
  return out;
}

/** The count beside a folder: exact once its whole contents are known,
 *  otherwise what has loaded so far with a "+", and nothing for a folder
 *  that may hold threads none of which have loaded yet. */
export function folderCountLabel(loaded: number, complete: boolean): string {
  if (complete) return String(loaded);
  return loaded > 0 ? `${loaded}+` : "";
}

/** The Files menu's older-pages row for a usePaginatedQuery status. While
 *  a page loads the row stays (as "Loading older files") so a thread with
 *  no files found yet keeps its pill and menu mounted across empty pages. */
export function olderFilesState(status: string): {
  canLoadOlder: boolean;
  loadingOlder: boolean;
} {
  return {
    canLoadOlder: status === "CanLoadMore" || status === "LoadingMore",
    loadingOlder: status === "LoadingMore",
  };
}

/** Keyboard stops in the search palette: its rows plus a "Load more chats"
 *  stop at the end while more pages exist. */
export function paletteItemCount(rows: number, hasLoadMore: boolean): number {
  return rows + (hasLoadMore ? 1 : 0);
}

/** Move the active stop by `delta`, clamped to the list. */
export function stepActive(index: number, delta: number, count: number): number {
  return Math.max(0, Math.min(index + delta, count - 1));
}
