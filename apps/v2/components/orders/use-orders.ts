"use client";

import { useEffect } from "react";
import { useConvexAuth, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Doc } from "@whirl/backend/convex/_generated/dataModel";

import { waitingRanOut } from "./order-model";

/* Client bindings for purchasing (convex/procurement.ts). The overview says
   who you are on which team; orders page in under that workspace. Nothing
   is asked of the server until someone is signed in, and the list waits
   for the workspace. A new workspace id is new query args, so the pages
   start over instead of mixing two teams' orders. */

export type PurchaseOrder = Doc<"purchaseOrders">;

/** One row of the team list. `buyerGone` is true on an approved order whose
 *  buyer can no longer check out. `abandoned` is the same, for owners only. */
export type ListedOrder = FunctionReturnType<typeof api.procurement.listOrders>["page"][number];

/** One order read fresh by id, with what an owner may reconcile on it. */
export type LinkedOrder = NonNullable<FunctionReturnType<typeof api.procurement.orderById>>;

export const ORDERS_PAGE_SIZE = 25;

export function useProcurement() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const overview = useQuery(api.procurement.overview, isAuthenticated ? {} : "skip");
  const list = usePaginatedQuery(
    api.procurement.listOrders,
    overview ? { workspaceId: overview.workspaceId } : "skip",
    { initialNumItems: ORDERS_PAGE_SIZE },
  );
  /* Asked of the server on its own, so a request waiting behind newer orders
     is never missed. */
  const waiting = usePaginatedQuery(
    api.procurement.listOrders,
    overview ? { workspaceId: overview.workspaceId, status: "requested" } : "skip",
    { initialNumItems: ORDERS_PAGE_SIZE },
  );
  const ranOut = waitingRanOut(waiting);
  const { loadMore } = waiting;
  useEffect(() => {
    if (ranOut) loadMore(ORDERS_PAGE_SIZE);
  }, [ranOut, loadMore]);
  return {
    authLoading: isLoading,
    isAuthenticated,
    overview,
    list,
    waiting,
    request: useMutation(api.procurement.request),
    transition: useMutation(api.procurement.transition),
    reconcile: useMutation(api.procurement.reconcile),
    correct: useMutation(api.procurement.correct),
    setOutcome: useMutation(api.procurement.setOutcome),
  };
}
