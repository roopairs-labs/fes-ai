"use client";

import { useEffect, useMemo, useState } from "react";
import { useAction, useConvexAuth, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";

import { api } from "@whirl/backend/convex/_generated/api";
import type { CatalogCategory } from "@whirl/backend/convex/connectors/categories";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { inBackground } from "@/lib/background-requests";
import { openAuthPopup } from "@/lib/integrations-data";
import { useLatched } from "@/lib/use-latched";
import { useQueryResult } from "@/lib/use-optional-query";

/* The apps on the Integrations page that connect through Composio: their
   logos, the person's connections, and the actions on them. The backend lives
   in packages/backend/convex/connectors. */

export type ConnectorsOverview = FunctionReturnType<
  typeof api.connectors.overview.overview
>;
export type ConnectorCard = ConnectorsOverview["curated"][number];
export type Revocation = ConnectorsOverview["revocations"][number];

/** Undefined while loading, and for anyone signed out. */
export function useConnectorsOverview(): ConnectorsOverview | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(api.connectors.overview.overview, isAuthenticated ? {} : "skip");
}

/** Refresh what the server keeps from Composio, like logos, when it is stale.
 *  Asks each time `enabled` turns on, which is each time the page opens. */
export function useCatalogRefresh(enabled: boolean) {
  const refresh = useAction(api.connectors.sync.refreshIfStale);
  useEffect(() => {
    if (!enabled) return;
    inBackground(refresh({})).catch(() => {
      // Branding is a nicety; the list still works with the fallback names.
    });
  }, [enabled, refresh]);
}

/* A popup that turns out not to be needed (no-auth toolkits connect on the
   spot): thrown through openAuthPopup so it closes the blank window. */
class ConnectedWithoutSignIn extends Error {}

export function useConnectorActions() {
  const connectAction = useAction(api.connectors.flow.connect);
  const reconnectAction = useAction(api.connectors.flow.reconnect);
  const disconnectAction = useAction(api.connectors.flow.disconnect);
  const dismissMutation = useMutation(api.connectors.overview.dismissRevocation);

  const viaPopup = async (
    start: () => Promise<{ redirectUrl: string | null }>,
  ): Promise<"popup" | "connected"> => {
    try {
      await openAuthPopup(async () => {
        const { redirectUrl } = await start();
        if (!redirectUrl) throw new ConnectedWithoutSignIn();
        return redirectUrl;
      });
      return "popup";
    } catch (error) {
      if (error instanceof ConnectedWithoutSignIn) return "connected";
      throw error;
    }
  };

  return {
    connect: (toolkit: string) => viaPopup(() => connectAction({ toolkit })),
    reconnect: (serverId: Id<"mcpServers">) =>
      viaPopup(() => reconnectAction({ serverId })),
    /** "revoking": removed from FES AI, revoke still being confirmed. */
    disconnect: (serverId: Id<"mcpServers">, revoke: boolean) =>
      disconnectAction({ serverId, revoke }),
    dismissRevocation: (cleanupId: Revocation["cleanupId"]) =>
      dismissMutation({ cleanupId }),
  };
}

/** Apps in each page of the catalog. Even, so two columns stay full. */
export const CATALOG_PAGE = 24;

/** Composio's catalog from our own copy, a page at a time and most used first.
 *  While another category loads, `page` is still the last one. A failed read
 *  throws, for the boundary around the list. */
export function useCatalogPages(category: CatalogCategory | null) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.connectors.browse.page,
    category ? { category } : {},
    { initialNumItems: CATALOG_PAGE },
  );
  const loading = status === "LoadingFirstPage";
  const page = useMemo(
    () => (loading ? null : { category, cards: results }),
    [loading, category, results],
  );
  return {
    page: useLatched(page),
    loading,
    loadingMore: status === "LoadingMore",
    canLoadMore: status === "CanLoadMore",
    loadMore: () => loadMore(CATALOG_PAGE),
  };
}

/** A search of the whole catalog, asked once the typing pauses. While
 *  `searching`, the results are the last query's. */
export function useCatalogSearch(query: string, enabled: boolean) {
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const { data, failed } = useQueryResult(
    api.connectors.browse.search,
    enabled && asked ? { search: asked } : "skip",
    "app search",
  );
  const results = useLatched(data ?? null);
  const searching = enabled && (asked !== query || (data === undefined && !failed));
  return { results, failed: failed && !searching, searching };
}
