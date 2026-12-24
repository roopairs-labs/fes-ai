"use client";

import { useMemo, useState } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";

import { reportClientError } from "@/components/errors/client-errors";
import { rowsFromPages, type PageOf } from "./paged-lists";

/* useQuery for data the page can live without (a usage pill, a status
   badge). Convex's useQuery throws a failed query into the render, which
   took the whole app down when one of these timed out on a busy deployment.
   This reads the same subscription through useQueries, which hands back the
   Error instead, and treats it as "not loaded yet". */
export function useOptionalQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
  region: string,
): FunctionReturnType<Query> | undefined {
  const key = optionalQueryKey(query, args);
  const queries = useMemo<RequestForQueries>(
    () => {
      const request: RequestForQueries = {};
      if (args !== "skip") request.value = { query, args };
      return request;
    },
    // `key` stands in for `query` and `args`. Both are fresh objects every
    // render (`api.x.y` is a proxy that builds a new reference on each read),
    // and a new request object each render makes useQueries reset its state
    // during render: "Too many re-renders".
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return settleOptional(useQueries(queries).value, region) as FunctionReturnType<Query> | undefined;
}

/**
 * useOptionalQuery for a paginated query, behind a "Load more" control.
 * Each loaded page is its own subscription keyed by its cursor (so pages
 * share Convex's per-subscription page boundaries), and an Error on any
 * page reads as "not loaded yet" rather than taking the screen down.
 */
export function useOptionalPaginatedQuery<Row>(
  query: FunctionReference<"query">,
  args: Record<string, unknown> | "skip",
  pageSize: number,
  region: string,
  keyOf: (row: Row) => string,
): { rows: Row[] | undefined; canLoadMore: boolean; loadMore: () => void } {
  const key = optionalQueryKey(query, args);
  const [chain, setChain] = useState<{ key: string; cursors: (string | null)[] }>({
    key,
    cursors: [null],
  });
  const cursors = chain.key === key ? chain.cursors : [null];
  const cursorsKey = JSON.stringify(cursors);
  const queries = useMemo<RequestForQueries>(
    () => {
      const request: RequestForQueries = {};
      if (args === "skip") return request;
      cursors.forEach((cursor, index) => {
        request[String(index)] = {
          query,
          args: { ...args, paginationOpts: { numItems: pageSize, cursor } },
        };
      });
      return request;
    },
    // `key` and `cursorsKey` stand in for `query`, `args` and `cursors`
    // (see useOptionalQuery).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, cursorsKey, pageSize],
  );
  const results = useQueries(queries);
  const pages = cursors.map(
    (_, index) => settleOptional(results[String(index)], region) as PageOf<Row> | undefined,
  );
  const { rows, last, complete } = rowsFromPages(pages, keyOf);
  const canLoadMore = complete && last !== undefined && !last.isDone;
  const loadMore = () => {
    if (!canLoadMore || !last) return;
    setChain({ key, cursors: [...cursors, last.continueCursor] });
  };
  return { rows, canLoadMore, loadMore };
}

/** Stable across renders for the same query name and args. */
export function optionalQueryKey(
  query: FunctionReference<"query">,
  args: Record<string, unknown> | "skip",
): string {
  return `${getFunctionName(query)}:${args === "skip" ? "skip" : JSON.stringify(args)}`;
}

const reported = new Set<string>();

/** An Error result reads as not loaded; it is logged once per region and message. */
export function settleOptional<T>(result: T | Error | undefined, region: string): T | undefined {
  if (!(result instanceof Error)) return result;
  const id = `${region}:${result.message}`;
  if (!reported.has(id)) {
    if (reported.size > 50) reported.clear();
    reported.add(id);
    reportClientError(result, { region });
  }
  return undefined;
}
