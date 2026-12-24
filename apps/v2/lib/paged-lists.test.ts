// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { groupThreads } from "./threads";
import {
  inReadingOrder,
  folderCountLabel,
  keepThroughCheckpoint,
  olderFilesState,
  paletteItemCount,
  stepActive,
  mergeAttachments,
  loadedRows,
  mergeThreadRows,
  shouldLoadMoreThreads,
  updateLoadedPages,
  type PageOf,
  type PagedStore,
} from "./paged-lists";

/* The client half of the paginated lists: optimistic edits reach every
   loaded page, pages stitch back into one list without gaps or repeats,
   and the transcript comes back in reading order. */

type Row = { id: string; createdAt: number; title?: string };
type Args = { threadId?: string; paginationOpts: { cursor: string | null; id: number } };

function pageOf(rows: Row[], isDone = false, continueCursor = "c"): PageOf<Row> {
  return { page: rows, isDone, continueCursor };
}

function fakeStore(entries: Array<{ args: Args; value: PageOf<Row> | undefined }>) {
  const map = new Map(entries.map((entry) => [JSON.stringify(entry.args), entry]));
  const store: PagedStore<Args, Row> = {
    getAllQueries: () => [...map.values()],
    setQuery: (_query, args, value) => {
      map.set(JSON.stringify(args), { args, value });
    },
  };
  return { store, map };
}

const rows = (from: number, to: number): Row[] =>
  Array.from({ length: to - from }, (_, i) => ({ id: `r${from + i}`, createdAt: from + i }));

describe("optimistic updates over paginated queries", () => {
  test("a patch reaches every loaded page of the matching thread only", () => {
    const { store, map } = fakeStore([
      { args: { threadId: "a", paginationOpts: { cursor: null, id: 1 } }, value: pageOf(rows(5, 10)) },
      { args: { threadId: "a", paginationOpts: { cursor: "c", id: 1 } }, value: pageOf(rows(0, 5), true) },
      { args: { threadId: "b", paginationOpts: { cursor: null, id: 2 } }, value: pageOf(rows(0, 3), true) },
      { args: { threadId: "a", paginationOpts: { cursor: "x", id: 1 } }, value: undefined },
    ]);
    updateLoadedPages(store, "q", (args) => args.threadId === "a", (page) =>
      page.map((row) => ({ ...row, title: "patched" })),
    );
    const values = [...map.values()];
    expect(values[0]!.value!.page.every((row) => row.title === "patched")).toBe(true);
    expect(values[1]!.value!.page.every((row) => row.title === "patched")).toBe(true);
    expect(values[2]!.value!.page.some((row) => row.title === "patched")).toBe(false);
    expect(values[3]!.value).toBeUndefined();
    expect(values[1]!.value!.isDone).toBe(true);
  });

  test("loadedRows reads across pages for one thread", () => {
    const { store } = fakeStore([
      { args: { threadId: "a", paginationOpts: { cursor: null, id: 1 } }, value: pageOf(rows(5, 10)) },
      { args: { threadId: "a", paginationOpts: { cursor: "c", id: 1 } }, value: pageOf(rows(0, 5), true) },
      { args: { threadId: "b", paginationOpts: { cursor: null, id: 2 } }, value: pageOf([{ id: "other", createdAt: 1 }]) },
    ]);
    const found = loadedRows(store, "q", (args) => args.threadId === "a");
    expect(found).toHaveLength(10);
    expect(found.some((row) => row.id === "other")).toBe(false);
  });

  test("rollback keeps rows through the checkpoint on every page, same-timestamp rows included", () => {
    const page = [
      { id: "u1", createdAt: 10 },
      { id: "a1", createdAt: 10 },
      { id: "u2", createdAt: 20 },
      { id: "a2", createdAt: 20 },
    ];
    expect(keepThroughCheckpoint(page, 10).map((row) => row.id)).toEqual(["u1", "a1"]);
    expect(keepThroughCheckpoint(page, 20)).toHaveLength(4);
  });
});

describe("stitching pages", () => {
  test("transcript pages arrive newest first and read oldest first", () => {
    const newestFirst = [...rows(0, 25)].reverse();
    expect(inReadingOrder(newestFirst).map((row) => row.createdAt)).toEqual(
      Array.from({ length: 25 }, (_, i) => i),
    );
    expect(newestFirst[0]!.createdAt).toBe(24);
  });

  test("sidebar rows: pages first, then pinned and single rows not yet loaded, once each", () => {
    const paged = rows(0, 3);
    const pinned = [{ id: "r1", createdAt: 1 }, { id: "old-pin", createdAt: -5 }];
    const open = [{ id: "opened-from-search", createdAt: -9 }, { id: "r2", createdAt: 2 }];
    expect(mergeThreadRows(paged, pinned, open, undefined).map((row) => row.id)).toEqual([
      "r0",
      "r1",
      "r2",
      "old-pin",
      "opened-from-search",
    ]);
  });

  test("the sidebar asks the server for more only as its window nears the loaded end", () => {
    expect(shouldLoadMoreThreads(20, 100, 20, true)).toBe(false);
    expect(shouldLoadMoreThreads(80, 100, 20, true)).toBe(true);
    expect(shouldLoadMoreThreads(100, 100, 20, true)).toBe(true);
    expect(shouldLoadMoreThreads(100, 100, 20, false)).toBe(false);
  });
});

describe("Files pill rows", () => {
  test("live and scanned attachments merge once per id, url required", () => {
    const live = [{ id: "a", name: "a.png", type: "image/png", url: "u-a" }];
    const scanned = [
      { id: "a", name: "a.png", type: "image/png", url: "u-a-old" },
      { id: "b", name: "b.pdf", type: "application/pdf", url: "u-b" },
      { id: "c", name: "pending.pdf", type: "application/pdf" },
    ];
    expect(mergeAttachments(live, scanned)).toEqual([
      { id: "a", name: "a.png", type: "image/png", url: "u-a" },
      { id: "b", name: "b.pdf", type: "application/pdf", url: "u-b" },
    ]);
  });
});

describe("folder count", () => {
  test("exact when complete, N+ while more may exist, blank when unknown", () => {
    expect(folderCountLabel(7, true)).toBe("7");
    expect(folderCountLabel(0, true)).toBe("0");
    expect(folderCountLabel(7, false)).toBe("7+");
    expect(folderCountLabel(0, false)).toBe("");
  });
});

describe("Files menu across empty pages", () => {
  test("the pill and the older-files row stay mounted while pages with no files load", () => {
    /* A thread whose newest pages hold no files, then one old upload: the
       statuses usePaginatedQuery walks through, with zero results until
       the last page. The row (and so the pill, which needs a file or this
       row) must never drop out before the upload arrives. */
    const walk = ["CanLoadMore", "LoadingMore", "CanLoadMore", "LoadingMore", "CanLoadMore", "LoadingMore"];
    for (const status of walk) {
      const state = olderFilesState(status);
      expect(state.canLoadOlder).toBe(true);
      expect(state.loadingOlder).toBe(status === "LoadingMore");
    }
    expect(olderFilesState("Exhausted")).toEqual({ canLoadOlder: false, loadingOlder: false });
    expect(olderFilesState("LoadingFirstPage")).toEqual({ canLoadOlder: false, loadingOlder: false });
  });
});

describe("Cmd+K browsing past the first page", () => {
  /* The palette's flat order is groupThreads' order: date buckets, newest
     first. Server pages arrive newest first, so a new page only appends. */
  const DAY = 86_400_000;
  const now = Date.now();
  const chats = Array.from({ length: 101 }, (_, i) => ({
    id: `t${i}`,
    pinnedAt: null as number | null,
    updatedAt: now - i * (DAY / 4),
  }));
  const flatOf = (rows: typeof chats) => groupThreads(rows).flatMap(([, items]) => items);

  test("101 unpinned chats with a 100-row first page: every chat is reachable by keyboard", () => {
    const first = flatOf(chats.slice(0, 100));
    // Walk down from the top: the last stop is "Load more chats".
    let count = paletteItemCount(first.length, true);
    let index = 0;
    for (let i = 0; i < 200; i += 1) index = stepActive(index, 1, count);
    expect(index).toBe(100);
    const loadMoreIndex = first.length;
    expect(index).toBe(loadMoreIndex);

    // Enter loads the next page; the active stop holds its place and is now
    // the 101st chat, and every earlier row kept its index.
    const all = flatOf(chats);
    count = paletteItemCount(all.length, false);
    expect(all.slice(0, 100).map((c) => c.id)).toEqual(first.map((c) => c.id));
    expect(all[index]?.id).toBe("t100");
    expect(stepActive(index, 1, count)).toBe(100);
    expect(new Set(all.map((c) => c.id)).size).toBe(101);
  });

  test("an active row mid-list does not move when the next page lands", () => {
    const first = flatOf(chats.slice(0, 100));
    const active = 42;
    const before = first[active]?.id;
    const after = flatOf(chats)[active]?.id;
    expect(after).toBe(before);
  });
});
