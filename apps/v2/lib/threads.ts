"use client";

import {
  createContext,
  createElement,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { OptimisticLocalStore } from "convex/browser";
import {
  useAction,
  useConvexAuth,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import {
  loadedRows,
  mergeThreadRows,
  updateLoadedPages,
  type PagedStore,
} from "./paged-lists";
import { newClientSendId } from "./client-send-id";
import { clockId } from "./clock-id";
import { clearThreadMessageCache } from "./message-cache";
import { ANALYTICS_EVENTS, captureEvent } from "./posthog";
import { requestDelete, showToast, usePendingDeleteIds } from "./toasts";
import { looksLikeConvexId } from "./thread-route";
import { useOptionalQuery, useQueryResult } from "./use-optional-query";

export type ThreadSummary = FunctionReturnType<
  typeof api.threads.listPage
>["page"][number];

/* Threads per server page. Large enough that a normal history arrives in
   the first page, exactly as it did before the listing was paginated; the
   sidebar's own 20-row DOM window still decides what is mounted. */
export const THREAD_PAGE_SIZE = 100;

export const PINNED_GROUP = "Pinned";

function startOfDay(value: Date) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/* Same buckets and labels as the main app. */
export function formatThreadGroup(updatedAt: number): string {
  const todayStart = startOfDay(new Date());
  const updatedStart = startOfDay(new Date(updatedAt));
  const dayDiff = Math.round((todayStart - updatedStart) / 86_400_000);
  if (dayDiff <= 0) return "Today";
  if (dayDiff === 1) return "Yesterday";
  if (dayDiff <= 7) return "Previous 7 days";
  if (dayDiff <= 30) return "Previous 30 days";
  return "Older";
}

/* Pinned first (freshest pin wins), then by last activity. */
function compareThreads(a: ThreadSummary, b: ThreadSummary) {
  if (a.pinnedAt !== null && b.pinnedAt !== null) return b.pinnedAt - a.pinnedAt;
  if (a.pinnedAt !== null) return -1;
  if (b.pinnedAt !== null) return 1;
  return b.updatedAt - a.updatedAt;
}

type ThreadListState = {
  /** Loaded pages plus every pinned thread; `undefined` while loading. */
  rows: ThreadSummary[] | undefined;
  /** The server has another page. */
  canLoadMore: boolean;
  /** Every page is loaded, so `rows` is the whole (non-incognito) history. */
  exhausted: boolean;
  loadMore: () => void;
  /** The listing failed. `rows` keeps what had loaded before that, if
   *  anything, and `retry` asks again. */
  failed: boolean;
  retry: () => void;
  /** `rows` are from before a failure, so no query moves them any more. */
  kept: boolean;
};

const DISABLED_LIST: ThreadListState = {
  rows: undefined,
  canLoadMore: false,
  exhausted: false,
  loadMore: () => {},
  failed: false,
  retry: () => {},
  kept: false,
};

function useThreadListSubscription(enabled: boolean): ThreadListState {
  const { results, status, loadMore } = usePaginatedQuery(
    api.threads.listPage,
    enabled ? {} : "skip",
    { initialNumItems: THREAD_PAGE_SIZE },
  );
  /* Pinned threads draw at the top whatever page they would sit on. */
  const pinned = useQuery(
    api.threads.listPinnedForCurrentUser,
    enabled ? {} : "skip",
  );
  return useMemo(() => {
    if (!enabled) return DISABLED_LIST;
    return {
      ...DISABLED_LIST,
      rows:
        status === "LoadingFirstPage" || pinned === undefined
          ? undefined
          : mergeThreadRows(results, pinned),
      canLoadMore: status === "CanLoadMore",
      exhausted: status === "Exhausted",
      loadMore: () => loadMore(THREAD_PAGE_SIZE),
    };
  }, [enabled, results, status, pinned, loadMore]);
}

/* One paginated subscription for the whole app frame. `usePaginatedQuery`
   gives every caller its own page ids, so without this each sidebar piece
   (list, search, prefetcher, sync dot, share menu, shell) would subscribe
   to the listing separately.

   It sits beside the app, in a boundary of its own, not above it: Convex
   throws a failed query into the render, and from above that replaced the
   whole page over a chat list. */
const ThreadListContext = createContext<ThreadListState | null>(null);

/** Changes one kept row, or drops it (`null`). Apart from the list, so the rows
 *  that call it don't all draw again whenever the list changes. */
type EditKept = (threadId: string, patch: Partial<ThreadSummary> | null) => void;
const EditKeptContext = createContext<EditKept>(() => {});

export function ThreadsProvider({ children }: { children?: ReactNode }) {
  const { isAuthenticated } = useConvexAuth();
  const [list, setList] = useState(DISABLED_LIST);
  const [attempt, setAttempt] = useState(0);
  const editKept = useCallback<EditKept>(
    (threadId, patch) =>
      setList((last) => {
        if (!last.kept) return last;
        const rows = last.rows?.flatMap((row) => {
          if (row.id !== threadId) return [row];
          return patch ? [{ ...row, ...patch }] : [];
        });
        return { ...last, rows };
      }),
    [],
  );
  /* Rows already on screen stay there while the listing loads again. */
  const onChange = useCallback(
    (next: ThreadListState) =>
      setList(({ rows }) =>
        next === DISABLED_LIST || next.rows || !rows
          ? next
          : { ...next, rows, kept: true, exhausted: false },
      ),
    [],
  );
  const onError = useCallback(
    () =>
      setList(({ rows }) => ({
        ...DISABLED_LIST,
        rows,
        failed: true,
        retry: () => setAttempt((count) => count + 1),
        kept: rows !== undefined,
      })),
    [],
  );
  return createElement(
    ThreadListContext.Provider,
    { value: list },
    createElement(
      SectionErrorBoundary,
      {
        label: "Chat history",
        variant: "silent",
        /* Signing out clears a failure too, and the rows it kept. */
        resetKey: `${isAuthenticated}:${attempt}`,
        onError,
      },
      createElement(ThreadListSubscription, {
        enabled: isAuthenticated,
        onChange,
      }),
    ),
    createElement(EditKeptContext.Provider, { value: editKept }, children),
  );
}

const ThreadListSubscription = memo(function ThreadListSubscription({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (list: ThreadListState) => void;
}) {
  const list = useThreadListSubscription(enabled);
  /* Before paint, so the rows land in the frame they arrived in. */
  useLayoutEffect(() => onChange(list), [list, onChange]);
  return null;
});

/* The shared listing when a ThreadsProvider is above, otherwise (a page
   outside the app frame) its own subscription. */
function useThreadList(enabled: boolean): ThreadListState {
  const shared = useContext(ThreadListContext);
  const own = useThreadListSubscription(enabled && shared === null);
  if (!enabled) return DISABLED_LIST;
  return shared ?? own;
}

/* Loaded threads, sorted, minus ones hidden by a ticking delete toast.
   `undefined` while loading (or while signed out — callers gate on auth).

   Nothing here moves during a turn — see the note on the query. Whether a
   thread is live is a separate subscription (useRunningThreadIds), so a
   reply streaming in doesn't hand this list a new identity thirty times a
   second and re-render every row that reads it. */
export function useThreads(enabled: boolean): ThreadSummary[] | undefined {
  const { rows, failed } = useThreadList(enabled);
  const pendingDeleteIds = usePendingDeleteIds();
  return useMemo(() => {
    /* A listing that failed counts as loaded, so nothing waits on it. */
    if (!rows) return failed ? [] : undefined;
    return rows
      .filter((thread) => !pendingDeleteIds.has(thread.id))
      .sort(compareThreads);
  }, [rows, failed, pendingDeleteIds]);
}

/* Paging controls for the sidebar's infinite scroll, and the way back when
   the listing failed. */
export function useThreadPaging(enabled: boolean) {
  const { canLoadMore, exhausted, loadMore, failed, retry, kept } =
    useThreadList(enabled);
  return { canLoadMore, exhausted, loadMore, failed, retry, kept };
}

/* Threads per page when an open folder pages its own contents. */
export const FOLDER_PAGE_SIZE = 50;

/* One folder's threads: whatever of it the main listing has loaded, plus
   the folder's own pages (threads:listFolderPage), so it fills without the
   sidebar being scrolled that far. Subscribes only while `enabled` (the
   folder is open). `loadMore` asks for the folder's next page.
   `complete` says `threads` is the folder's whole contents: its own pages
   ran out, or the main listing has every page loaded. */
export function useFolderThreads(
  folderId: string,
  listed: ThreadSummary[],
  enabled: boolean,
): {
  threads: ThreadSummary[];
  complete: boolean;
  canLoadMore: boolean;
  loadMore: () => void;
} {
  const { exhausted: listingExhausted } = useThreadList(true);
  const { results, status, loadMore } = usePaginatedQuery(
    api.threads.listFolderPage,
    enabled ? { folderId: folderId as Id<"folders"> } : "skip",
    { initialNumItems: FOLDER_PAGE_SIZE },
  );
  const pendingDeleteIds = usePendingDeleteIds();
  const threads = useMemo(
    () =>
      mergeThreadRows(listed, results)
        .filter(
          (thread) =>
            thread.folderId === folderId && !pendingDeleteIds.has(thread.id),
        )
        .sort(compareThreads),
    [listed, results, folderId, pendingDeleteIds],
  );
  return {
    threads,
    complete: listingExhausted || (enabled && status === "Exhausted"),
    canLoadMore: enabled && status === "CanLoadMore",
    loadMore: () => loadMore(FOLDER_PAGE_SIZE),
  };
}

/* One thread in sidebar shape: from the loaded listing when it's there,
   otherwise fetched on its own (a thread opened from search or a link that
   is older than the pages loaded so far). A row kept from a listing that
   failed doesn't count: the open chat has to know at once when it is locked.
   `undefined` while unknown, `null` when there is no such chat for this
   user: a malformed id (no query is sent for it), a truncated link, a
   deleted row or another account's thread. Never throws: the id comes
   straight from the URL and this runs in the app shell, outside any chat
   error boundary. */
export function useThreadSummary(
  threadId: string | null | undefined,
  enabled: boolean,
): ThreadSummary | null | undefined {
  const plausible = Boolean(threadId) && looksLikeConvexId(threadId!);
  const { kept } = useThreadList(enabled);
  const threads = useThreads(enabled);
  const listed =
    plausible && threadId
      ? threads?.find((thread) => thread.id === threadId)
      : undefined;
  const fetched = useOptionalQuery(
    api.threads.getForCurrentUser,
    enabled && plausible && threadId && threads !== undefined && (!listed || kept)
      ? { threadId }
      : "skip",
    "Open chat",
  );
  if (threadId && !plausible) return null;
  return fetched === undefined ? listed : fetched;
}

/* Whether the routed chat exists for this user: false for an id that isn't
   one (no query sent), otherwise the server's explicit answer
   (threads:existsForCurrentUser, which counts the caller's own incognito
   chats). A chat already in the listing is known to exist without asking;
   one in rows kept from a failure is asked about too, so the answer is there
   when those rows go. A check that fails counts as yes: the chat opens, and
   its own messages say what's wrong. `undefined` while unknown. */
export function useThreadExists(
  threadId: string | null | undefined,
  enabled: boolean,
): boolean | undefined {
  const plausible = Boolean(threadId) && looksLikeConvexId(threadId!);
  const { kept } = useThreadList(enabled);
  const threads = useThreads(enabled);
  const listed =
    plausible && threads?.some((thread) => thread.id === threadId) === true;
  const { data: answer, failed } = useQueryResult(
    api.threads.existsForCurrentUser,
    enabled && plausible && threadId && (!listed || kept) ? { threadId } : "skip",
    "Open chat",
  );
  if (!threadId) return undefined;
  if (!plausible) return false;
  return answer ?? (listed || failed || undefined);
}

const NO_RUNNING_THREADS: ReadonlySet<string> = new Set();

/* The threads with a turn in flight. Tiny and churning, where the listing
   above is large and still. */
export function useRunningThreadIds(enabled: boolean): ReadonlySet<string> {
  const ids = useOptionalQuery(api.threads.runningThreadIds, enabled ? {} : "skip", "Running chats");
  return useMemo(
    () => (ids && ids.length > 0 ? new Set(ids) : NO_RUNNING_THREADS),
    [ids],
  );
}

/* Split folder members out; threads pointing at a deleted folder fall back
   to the loose list so they never vanish. Generic so the cached-snapshot
   skeleton can reuse the exact same layout logic. */
export function partitionThreadsByFolder<
  T extends { folderId: string | null },
>(threads: T[], folderIds: ReadonlySet<string>) {
  const byFolder = new Map<string, T[]>();
  const loose: T[] = [];
  for (const thread of threads) {
    if (thread.folderId && folderIds.has(thread.folderId)) {
      const members = byFolder.get(thread.folderId) ?? [];
      members.push(thread);
      byFolder.set(thread.folderId, members);
    } else {
      loose.push(thread);
    }
  }
  return { byFolder, loose };
}

/* Collapse the (already sorted) list into contiguous [label, threads] runs —
   pinned threads surface as one "Pinned" run at the top. */
export function groupThreads<
  T extends { pinnedAt: number | null; updatedAt: number },
>(threads: T[]): Array<[string, T[]]> {
  const groups: Array<[string, T[]]> = [];
  for (const thread of threads) {
    const label =
      thread.pinnedAt !== null ? PINNED_GROUP : formatThreadGroup(thread.updatedAt);
    const last = groups[groups.length - 1];
    if (last && last[0] === label) last[1].push(thread);
    else groups.push([label, [thread]]);
  }
  return groups;
}

type ListArgs = { paginationOpts: unknown };
const anyPage = () => true;
const pagedStore = (store: OptimisticLocalStore) =>
  store as unknown as PagedStore<ListArgs, ThreadSummary>;

/* Optimistic edits reach every place a thread row can be cached: each
   loaded sidebar page, the pinned list, and a single-thread fetch. */
function patchThread(
  store: OptimisticLocalStore,
  threadId: Id<"threads">,
  patch: Partial<ThreadSummary>,
) {
  const apply = (thread: ThreadSummary) =>
    thread.id === threadId ? { ...thread, ...patch } : thread;
  for (const query of [api.threads.listPage, api.threads.listFolderPage]) {
    updateLoadedPages(pagedStore(store), query, anyPage, (page) => page.map(apply));
  }
  const pinned = store.getQuery(api.threads.listPinnedForCurrentUser, {});
  if (pinned) {
    store.setQuery(api.threads.listPinnedForCurrentUser, {}, pinned.map(apply));
  }
  const single = store.getQuery(api.threads.getForCurrentUser, { threadId });
  if (single) {
    store.setQuery(api.threads.getForCurrentUser, { threadId }, apply(single));
  }
}

function findCachedThread(
  store: OptimisticLocalStore,
  threadId: Id<"threads">,
): ThreadSummary | undefined {
  return (
    [api.threads.listPage, api.threads.listFolderPage]
      .flatMap((query) => loadedRows(pagedStore(store), query, anyPage))
      .find((thread) => thread.id === threadId) ??
    store
      .getQuery(api.threads.listPinnedForCurrentUser, {})
      ?.find((thread) => thread.id === threadId) ??
    store.getQuery(api.threads.getForCurrentUser, { threadId }) ??
    undefined
  );
}

/* Pinning moves a row in or out of the pinned list, which the pages alone
   can't express for a thread older than the loaded pages. */
function setPinnedLocally(
  store: OptimisticLocalStore,
  threadId: Id<"threads">,
  pinnedAt: number | null,
) {
  const row = findCachedThread(store, threadId);
  patchThread(store, threadId, { pinnedAt });
  const pinned = store.getQuery(api.threads.listPinnedForCurrentUser, {});
  if (!pinned) return;
  const without = pinned.filter((thread) => thread.id !== threadId);
  store.setQuery(
    api.threads.listPinnedForCurrentUser,
    {},
    pinnedAt !== null && row ? [{ ...row, pinnedAt }, ...without] : without,
  );
}

function removeThreadLocally(
  store: OptimisticLocalStore,
  threadId: Id<"threads">,
) {
  for (const query of [api.threads.listPage, api.threads.listFolderPage]) {
    updateLoadedPages(pagedStore(store), query, anyPage, (page) =>
      page.filter((thread) => thread.id !== threadId),
    );
  }
  const pinned = store.getQuery(api.threads.listPinnedForCurrentUser, {});
  if (pinned) {
    store.setQuery(
      api.threads.listPinnedForCurrentUser,
      {},
      pinned.filter((thread) => thread.id !== threadId),
    );
  }
  if (store.getQuery(api.threads.getForCurrentUser, { threadId }) !== undefined) {
    store.setQuery(api.threads.getForCurrentUser, { threadId }, null);
  }
}

/** At a limit, the server says so in words: show them. Any other error is
 *  still the caller's. */
function showLimit(error: unknown, ...codes: string[]) {
  const data = (error as { data?: { code?: string; message?: string } }).data;
  if (!data?.code || !codes.includes(data.code) || !data.message) throw error;
  showToast(data.message);
}

export function useThreadActions() {
  const editKept = useContext(EditKeptContext);
  const compactThread = useAction(api.compaction.compactThread);
  const updateThread = useMutation(
    api.threads.updateThread,
  ).withOptimisticUpdate((store, args) => {
    patchThread(store, args.threadId, {
      title: args.title,
      titleStatus: "ready",
      // Convex invokes optimistic updaters for mutations, outside render.
      // eslint-disable-next-line react-hooks/purity
      updatedAt: Date.now(),
    });
  });
  /* Optimistic so the shimmer starts on the click, not on the round trip —
     the backend clears it whichever way the model goes. */
  const regenerateTitleMutation = useMutation(
    api.threads.regenerateTitle,
  ).withOptimisticUpdate((store, args) => {
    patchThread(store, args.threadId, { titleStatus: "generating" });
  });
  const setPinnedMutation = useMutation(
    api.threads.setPinned,
  ).withOptimisticUpdate((store, args) => {
    setPinnedLocally(
      store,
      args.threadId,
      // Convex invokes optimistic updaters for mutations, outside render.
      // eslint-disable-next-line react-hooks/purity
      args.pinned ? Date.now() : null,
    );
  });
  const setFolderMutation = useMutation(
    api.threads.setFolder,
  ).withOptimisticUpdate((store, args) => {
    patchThread(store, args.threadId, { folderId: args.folderId });
  });
  const deleteThreadMutation = useMutation(
    api.threads.deleteThread,
  ).withOptimisticUpdate((store, args) => {
    removeThreadLocally(store, args.threadId);
  });
  const startDeleteMutation = useMutation(api.threadDeletion.start);
  const undoDeleteMutation = useMutation(api.threadDeletion.undo);
  const shareThreadMutation = useMutation(api.threads.shareThread);
  /* Not optimistic: until the server answers, the link still works. */
  const unshareThreadMutation = useMutation(api.threads.unshareThread);

  return useMemo(
    () => ({
      rename: async (threadId: Id<"threads">, title: string) => {
        await updateThread({ threadId, title });
        editKept(threadId, { title, titleStatus: "ready" });
        captureEvent(ANALYTICS_EVENTS.threadRenamed, {
          title_length: title.length,
        });
      },
      /* Re-names the thread from the whole conversation, not just its
         opening message. */
      regenerateTitle: async (threadId: Id<"threads">) => {
        await regenerateTitleMutation({ threadId });
        captureEvent(ANALYTICS_EVENTS.threadTitleRegenerated);
      },
      /* Idempotent — re-sharing hands back the existing token. */
      share: async (threadId: Id<"threads">) => {
        const result = (await shareThreadMutation({ threadId })) as {
          shareId: string;
        };
        captureEvent(ANALYTICS_EVENTS.threadShared);
        return result;
      },
      /* Kills the link for good; sharing again mints a fresh token. */
      unshare: async (threadId: Id<"threads">) => {
        await unshareThreadMutation({ threadId });
        editKept(threadId, { shareId: null });
        captureEvent(ANALYTICS_EVENTS.threadShareRevoked);
      },
      setPinned: async (threadId: Id<"threads">, pinned: boolean) => {
        try {
          await setPinnedMutation({ threadId, pinned });
          editKept(threadId, { pinnedAt: pinned ? Date.now() : null });
        } catch (error) {
          showLimit(error, "PIN_LIMIT");
          return;
        }
        captureEvent(ANALYTICS_EVENTS.threadPinToggled, { pinned });
      },
      setFolder: async (
        threadId: Id<"threads">,
        folderId: Id<"folders"> | null,
      ) => {
        await setFolderMutation({ threadId, folderId });
        editKept(threadId, { folderId });
        captureEvent(ANALYTICS_EVENTS.threadFolderChanged, {
          has_folder: folderId !== null,
        });
      },
      /* Hidden immediately, here and on the server; the hard delete fires
         when the undo window on the toast runs out, unless someone pressed
         Undo or Delete for this chat in another tab since. */
      requestDelete: (thread: Pick<ThreadSummary, "id" | "title">) => {
        const attempt = newClientSendId();
        requestDelete({
          id: thread.id,
          message: `Deleted "${thread.title}"`,
          errorMessage: `Couldn't delete "${thread.title}". Try again.`,
          deletingMessage: `Deleting "${thread.title}"…`,
          restoredMessage: `"${thread.title}" was brought back in another tab.`,
          restoreErrorMessage: `Couldn't bring "${thread.title}" back.`,
          start: async () => {
            const started = await startDeleteMutation({
              threadId: thread.id,
              attempt,
              pressedAt: Date.now(),
              clock: clockId(),
            });
            if (started) clearThreadMessageCache(thread.id);
            return started;
          },
          restore: () =>
            undoDeleteMutation({
              threadId: thread.id,
              pressedAt: Date.now(),
              clock: clockId(),
            }),
          commit: async () => {
            const deleted = await deleteThreadMutation({
              threadId: thread.id,
              attempt,
            });
            if (deleted === false) return;
            editKept(thread.id, null);
            /* Again: a tab with the chat open may have saved it since. */
            clearThreadMessageCache(thread.id);
            captureEvent(ANALYTICS_EVENTS.threadDeleted);
          },
        });
      },
      compact: async (threadId: Id<"threads">) => {
        try {
          await compactThread({ threadId });
        } catch (error) {
          showLimit(error, "COMPACT_LIMIT", "COMPACT_UNAVAILABLE", "COMPACT_PLAN_REQUIRED", "COMPACT_BALANCE", "WORKSPACE_BILLING_UNAVAILABLE");
        }
      },
    }),
    [
      editKept,
      updateThread,
      regenerateTitleMutation,
      setPinnedMutation,
      setFolderMutation,
      startDeleteMutation,
      undoDeleteMutation,
      deleteThreadMutation,
      shareThreadMutation,
      unshareThreadMutation,
      compactThread,
    ],
  );
}
