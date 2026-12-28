"use client";

import { useEffect, useMemo, useRef } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { useCachedList } from "./cached-list";
import type { McpServer } from "./mcp-servers";
import { oauthMessageOrigins, readOAuthMessage } from "./oauth-message";
import { useOptionalQuery } from "./use-optional-query";

/* Client bindings for the /integrations store. Rows follow the app-wide
   cache-then-live pattern: the last visit's list paints immediately from
   localStorage, the live query replaces it (and refreshes the cache) when
   Convex answers. lib/integrations.ts stays the composer's lean mention
   feed; this file is the management surface. */

const STORE_CACHE_KEY = "integrations-store";
const INSTALLED_CACHE_KEY = "integrations-installed";

export type IntegrationAuthMode = "none" | "oauth" | "apiKey";

/** A store listing as the browse card needs it — branding, the auth recipe,
 *  and whether the caller already holds an install of it. */
export type StoreIntegration = {
  id: Id<"integrations">;
  name: string;
  description?: string;
  author?: string;
  /** The shelf the browse page groups this under; null = not yet shelved. */
  category: string | null;
  verified: boolean;
  logoUrl: string | null;
  bannerUrl: string | null;
  iconSvg?: string;
  authMode: IntegrationAuthMode;
  authFields: { key: string; label: string }[];
  authInstructions?: string;
  toolCount: number;
  /** True => adding runs Composio's hosted sign-in instead of MCP OAuth. */
  composioConnect: boolean;
  installedServerId: Id<"mcpServers"> | null;
  installedConnected: boolean;
};

/** One of the caller's installs, joined with the listing's branding. */
export type InstalledIntegration = {
  serverId: Id<"mcpServers">;
  name: string;
  description?: string;
  verified: boolean;
  logoUrl: string | null;
  iconSvg?: string;
  tools?: { name: string; description: string; completed?: string }[];
  authMode: IntegrationAuthMode;
  enabled: boolean;
  oauthConnected: boolean;
  composioConnect: boolean;
  composioConnected: boolean;
  /** The stored credential worked once and stopped — this owes a reconnect. */
  needsReauth: boolean;
  /** When it stopped, for "expired 2 days ago". */
  authExpiredAt?: number;
  lastError?: string;
};

/** Every store listing, cache-then-live. Null only before the first-ever
 *  answer (no cache yet) — the browse card's skeleton state. */
export function useIntegrationStore(): StoreIntegration[] | null {
  const live = useQuery(api.integrationStore.listStore);
  const rows = useMemo(
    () =>
      live?.map(
        (row): StoreIntegration => ({
          id: row.id,
          name: row.name,
          description: row.description,
          author: row.author,
          category: row.category ?? null,
          verified: row.verified,
          logoUrl: row.logoUrl,
          bannerUrl: row.bannerUrl,
          iconSvg: row.iconSvg,
          authMode: row.authMode as IntegrationAuthMode,
          authFields: row.authFields,
          authInstructions: row.authInstructions,
          toolCount: row.tools.length,
          composioConnect: row.composioConnect,
          installedServerId: row.installedServerId,
          installedConnected: row.installedConnected,
        }),
      ),
    [live],
  );
  return useCachedList(STORE_CACHE_KEY, rows);
}

/** The live store entries attached to an assistant suggestion phase.
 *  Unlike the browse shelf this deliberately skips the local cache: a chat
 *  card should disappear when its listing is no longer available, and install
 *  state needs to flip as soon as the modal finishes. */
export function useSuggestedIntegrations(
  ids: Id<"integrations">[],
): StoreIntegration[] | undefined {
  return useQuery(api.integrationStore.listSuggested, { ids }) as
    | StoreIntegration[]
    | undefined;
}

/** The signed-in user's installs, cache-then-live. Empty array while signed
 *  out (callers gate the signed-out face before this matters). */
export function useInstalledIntegrations(): InstalledIntegration[] | null {
  const { isAuthenticated } = useConvexAuth();
  return useInstalledRows(useQuery(api.integrationStore.listInstalled, isAuthenticated ? {} : "skip"));
}

/** The same installs for a line in a chat, which only takes its icon and
 *  words from them and is there without them too. */
export function useInstalledBranding(): InstalledIntegration[] | null {
  const { isAuthenticated } = useConvexAuth();
  return useInstalledRows(
    useOptionalQuery(api.integrationStore.listInstalled, isAuthenticated ? {} : "skip", "Integration icons"),
  );
}

function useInstalledRows(
  live: FunctionReturnType<typeof api.integrationStore.listInstalled> | undefined,
): InstalledIntegration[] | null {
  const rows = useMemo(
    () =>
      live?.map(
        (row): InstalledIntegration => ({
          serverId: row.serverId,
          name: row.name,
          description: row.description,
          verified: row.verified,
          logoUrl: row.logoUrl,
          iconSvg: row.iconSvg,
          tools: row.tools ?? [],
          authMode: row.authMode as IntegrationAuthMode,
          enabled: row.enabled,
          oauthConnected: row.oauthConnected,
          composioConnect: row.composioConnect,
          composioConnected: row.composioConnected,
          needsReauth: row.needsReauth,
          authExpiredAt: row.authExpiredAt,
          lastError: row.lastError,
        }),
      ),
    [live],
  );
  return useCachedList(INSTALLED_CACHE_KEY, rows);
}

/**
 * Every connection whose sign-in or keys stopped working, whatever it connects
 * through. The red dot on Integrations in the sidebar and the tab bar reads
 * this, and the page lists the same ones under "Needs attention".
 */
export function useExpiredIntegrations(): McpServer[] {
  const { isAuthenticated } = useConvexAuth();
  const servers = useOptionalQuery(api.mcpServers.listServers, isAuthenticated ? {} : "skip", "Expired sign-ins");
  return useMemo(
    () => (servers ?? []).filter((server) => server.needsReauth),
    [servers],
  );
}

/** The sign-in this tab started last. */
let latest: { popup: Window | null } = { popup: null };

/**
 * Open a sign-in popup and point it at whatever URL `getUrl` resolves. The
 * popup opens synchronously (so the browser counts it as user-initiated) and
 * navigates once the URL arrives; a blocked popup falls back to a full-page
 * redirect. False means nothing opened: the person closed it before that, or
 * started another sign-in. Each one closes the popup of the last and opens a
 * new one, so two apps never share it and it's always in front.
 * Both the MCP OAuth and Composio callbacks post the same `mcp-oauth`
 * message back, and the reactive queries flip rows to "connected" on their
 * own.
 */
export async function openAuthPopup(getUrl: () => Promise<string>): Promise<boolean> {
  // A popup starts with a copy of this tab's storage.
  takeLeftFrom();
  latest.popup?.close();
  const popup = window.open("", "_blank", "width=520,height=720");
  const opening = { popup };
  latest = opening;
  if (popup) showOpening(popup);
  try {
    const url = await getUrl();
    if (popup?.closed || latest !== opening) return false;
    if (!popup) rememberLeftFrom();
    (popup ?? window).location.href = url;
    return true;
  } catch (error) {
    popup?.close();
    throw error;
  }
}

const LEFT_FROM_KEY = "fes:sign-in-left-from";

function rememberLeftFrom() {
  try {
    const { pathname, search } = window.location;
    sessionStorage.setItem(LEFT_FROM_KEY, pathname + search);
  } catch {
    // Storage off: /connectors/verify offers a link back instead.
  }
}

/** The page this tab was on when it left to sign in itself, because its popup
 *  was blocked. Null in a popup. Asking forgets it. */
export function takeLeftFrom(): string | null {
  try {
    const path = sessionStorage.getItem(LEFT_FROM_KEY);
    sessionStorage.removeItem(LEFT_FROM_KEY);
    return path;
  } catch {
    return null;
  }
}

/** The URL can take a few seconds, and the popup is blank until then. */
function showOpening(popup: Window) {
  const text = "Opening the sign-in page…";
  const { color, backgroundColor, fontFamily } = getComputedStyle(window.document.body);
  try {
    popup.document.title = text;
    popup.document.body.textContent = text;
    popup.document.body.style.cssText = `margin: 0; height: 100vh; display: grid; place-items: center; font: 14px ${fontFamily}; color: ${color}; background: ${backgroundColor}`;
  } catch {
    // Signing in works from a blank window too.
  }
}

/** Fires `onResult` when a sign-in popup reports back. Only messages from
 *  the app's own origin or Convex's callback pages count, and only with a
 *  well-formed payload (lib/oauth-message.ts). */
export function useOAuthResult(
  onResult: (result: { ok: boolean; error?: string }) => void,
) {
  const callback = useRef(onResult);
  useEffect(() => {
    callback.current = onResult;
  }, [onResult]);

  useEffect(() => {
    // Only the app itself and Convex's callback pages may report a result.
    const allowed = oauthMessageOrigins(window.location.origin);
    const onMessage = (event: MessageEvent) => {
      const result = readOAuthMessage(event, allowed);
      if (!result) return;
      // That popup closes itself now. Held on to, its page would stay in memory.
      latest.popup = null;
      callback.current(result);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
}

/**
 * A human-readable message out of a failed Convex call. ConvexError data
 * comes through verbatim; plain server errors arrive wrapped in transport
 * noise ("[CONVEX A(...)] ... Uncaught Error: the actual words"), so the
 * real sentence is dug out — and anything redacted or unrecognizable falls
 * back to the caller's phrasing.
 */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof ConvexError && typeof error.data === "string") {
    return error.data;
  }
  if (error instanceof Error && error.message) {
    const raw = error.message;
    const marker = raw.lastIndexOf("Uncaught Error: ");
    const message =
      marker >= 0 ? raw.slice(marker + "Uncaught Error: ".length) : raw;
    const line = message.split("\n")[0]?.trim();
    if (line && !line.startsWith("[CONVEX") && line !== "Server Error") {
      return line;
    }
  }
  return fallback;
}
