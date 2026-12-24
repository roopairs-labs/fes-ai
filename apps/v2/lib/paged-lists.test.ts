// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  inReadingOrder,
  keepThroughCheckpoint,
  loadedRows,
  mergeThreadRows,
  rowsFromPages,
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

  test("rowsFromPages stops at a loading page, dedupes boundaries and reports completeness", () => {
    expect(rowsFromPages<Row>([undefined], (row) => row.id)).toEqual({
      rows: undefined,
      last: undefined,
      complete: false,
    });
    const first = pageOf(rows(0, 3), false, "c1");
    const second = pageOf([...rows(2, 3), ...rows(3, 5)], true, "c2");
    const all = rowsFromPages([first, second], (row) => row.id);
    expect(all.rows!.map((row) => row.id)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    expect(all.complete).toBe(true);
    expect(all.last).toBe(second);
    const partial = rowsFromPages([first, undefined], (row) => row.id);
    expect(partial.rows).toHaveLength(3);
    expect(partial.complete).toBe(false);
    expect(partial.last).toBe(first);
  });

  test("the sidebar asks the server for more only as its window nears the loaded end", () => {
    expect(shouldLoadMoreThreads(20, 100, 20, true)).toBe(false);
    expect(shouldLoadMoreThreads(80, 100, 20, true)).toBe(true);
    expect(shouldLoadMoreThreads(100, 100, 20, true)).toBe(true);
    expect(shouldLoadMoreThreads(100, 100, 20, false)).toBe(false);
  });
});
