"use client";

import { useMemo } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";

import { reportClientError } from "@/components/errors/client-errors";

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
  const key = args === "skip" ? "skip" : JSON.stringify(args);
  const queries = useMemo<RequestForQueries>(
    () => {
      const request: RequestForQueries = {};
      if (args !== "skip") request.value = { query, args };
      return request;
    },
    // `key` stands in for `args`, which is a fresh object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, key],
  );
  return settleOptional(useQueries(queries).value, region) as FunctionReturnType<Query> | undefined;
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
