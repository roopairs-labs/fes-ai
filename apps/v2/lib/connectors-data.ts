"use client";

import { useEffect, useState } from "react";
import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { openAuthPopup } from "@/lib/integrations-data";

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
    refresh({}).catch(() => {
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

/** "More apps": debounced search over Composio's whole catalog. Stale
 *  answers are dropped so a slow early query can't overwrite a newer one.
 *  While `searching`, the results are the last query's. */
export function useCatalogSearch(query: string, enabled: boolean) {
  const search = useAction(api.connectors.overview.searchCatalog);
  const [answer, setAnswer] = useState<{
    query: string;
    results: ConnectorCard[] | null;
    error: unknown;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let latest = true;
    const settle = (results: ConnectorCard[] | null, error: unknown) => {
      if (latest) setAnswer({ query, results, error });
    };
    const timer = setTimeout(() => {
      search({ search: query }).then(
        (found) => settle(found, null),
        (reason: unknown) => settle(null, reason),
      );
    }, 300);
    return () => {
      latest = false;
      clearTimeout(timer);
    };
  }, [query, enabled, search]);

  const searching = answer?.query !== query;
  return {
    results: answer?.results ?? null,
    error: searching ? null : answer.error,
    searching,
  };
}
