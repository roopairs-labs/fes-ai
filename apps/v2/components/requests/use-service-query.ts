"use client";

import { useMemo } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { optionalQueryKey } from "@/lib/use-optional-query";

// A failed check is not an empty history. Never start a new job when the
// receipt lookup fails, or throw that failure into the surrounding chat.
export function useServiceQuery<Q extends FunctionReference<"query">>(
  query: Q, args: FunctionArgs<Q> | "skip",
): FunctionReturnType<Q> | Error | undefined {
  const key = optionalQueryKey(query, args);
  const queries = useMemo<RequestForQueries>(() => {
    if (args === "skip") return {};
    return { service: { query, args } };
    // Convex references are proxies. The key tracks the function name and arguments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return useQueries(queries).service;
}
