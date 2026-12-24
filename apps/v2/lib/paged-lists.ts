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
 * Rows from a chain of loaded pages, in page order, stopping at the first
 * page still loading, one row per key. Overlap at a page boundary (a row
 * that moved while the next page was in flight) shows once.
 */
export function rowsFromPages<T>(
  pages: ReadonlyArray<PageOf<T> | undefined>,
  keyOf: (row: T) => string,
): { rows: T[] | undefined; last: PageOf<T> | undefined; complete: boolean } {
  if (pages[0] === undefined) return { rows: undefined, last: undefined, complete: false };
  const seen = new Set<string>();
  const rows: T[] = [];
  let last: PageOf<T> | undefined;
  for (const page of pages) {
    if (page === undefined) return { rows, last, complete: false };
    last = page;
    for (const row of page.page) {
      const key = keyOf(row);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  return { rows, last, complete: true };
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
