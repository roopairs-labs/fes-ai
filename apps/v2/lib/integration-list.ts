import { INTEGRATIONS } from "@whirl/backend/convex/integrationRegistry/entries";
import {
  INTEGRATION_CATEGORIES,
  type IntegrationEntry,
  type IntegrationKeyField,
  type LiveIntegration,
} from "@whirl/backend/convex/integrationRegistry/types";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import type { ConnectorCard, ConnectorsOverview, Revocation } from "./connectors-data";
import type { MentionTarget } from "./integrations";
import type { InstalledIntegration, StoreIntegration } from "./integrations-data";
import type { McpServer } from "./mcp-servers";
import { FALLBACK_CATEGORY, groupByCategory, STORE_CATEGORY_ORDER } from "./store-categories";

/* Everything on the Integrations page, as one list. The apps come from the
   registry, from listings an admin approved, and from Composio's wider
   catalog; the person's connections come from three queries. All of it turns
   into one shape here, so the page has one card and one Connect button. */

export type ConnectionStatus =
  | "connected"
  | "paused"
  | "finishing"
  | "pending"
  | "needs_reconnect"
  | "error";

export type Connection = {
  serverId: Id<"mcpServers">;
  status: ConnectionStatus;
  error: string | null;
  connectedAt: number | null;
  /** Who signed in, for an app that says. Often an email address. */
  account: string | null;
  /** How to sign in again. Null when the app has no sign-in. */
  signIn: "composio" | "oauth" | "keys" | null;
  /** FES AI can also take back its access at the app itself. */
  canRevoke: boolean;
};

export type ItemConnect =
  | { via: "composio"; toolkit: string }
  | { via: "oauth"; url: string }
  | { via: "keys" }
  | { via: "listing"; id: Id<"integrations"> };

/** What a person pastes for an app that uses keys, and where it goes. */
export type ItemKeys = { url: string; fields: IntegrationKeyField[]; help?: string };

export type ItemLogo = {
  url: string | null;
  /** A listing's one-color icon, for when it has no picture. */
  svg?: string;
  /** The color behind a mark that has no background of its own. */
  tile?: string;
};

export type IntegrationItem = {
  id: string;
  name: string;
  description: string;
  /** What the person should know before connecting. */
  note?: string;
  category: string;
  logo: ItemLogo;
  verified: boolean;
  /** Null for a listing that was taken down after the person connected it. */
  connect: ItemConnect | null;
  keys?: ItemKeys;
  /** Nobody can connect it yet, so it has no Connect button. */
  notReady?: boolean;
  /** Null when not connected, undefined until we know. */
  connection: Connection | null | undefined;
  /** Disconnects FES AI is still following up at the app, newest first. */
  reminders: Revocation[];
};

export type ComingSoonItem = Pick<IntegrationItem, "id" | "name" | "description" | "category" | "logo">;

export type IntegrationSources = {
  entries?: readonly IntegrationEntry[];
  /** Undefined while loading, as in the queries. Pass empty lists for someone
   *  signed out. */
  overview:
    | (Pick<ConnectorsOverview, "configured" | "connections" | "revocations"> & {
        curated?: ConnectorsOverview["curated"];
      })
    | undefined;
  store: readonly StoreIntegration[] | null;
  installed: readonly InstalledIntegration[] | null;
  servers: readonly McpServer[] | undefined;
};

/** Most marks are drawn for a white page, in dark mode too. */
const WHITE = "#fff";

/** In place of an app's own note while its sign-in isn't the small one that the
 *  note describes (backend connectors/authConfigs.ts). */
const ASKS_FOR_MORE =
  "Right now this app's sign-in asks for more than FES AI uses. Read the list before you allow it.";

/** Where Composio serves an app's logo. Search results carry this address,
 *  but a saved connection doesn't. */
const composioLogo = (toolkit: string) =>
  `https://logos.composio.dev/api/${encodeURIComponent(toolkit)}`;

/** Compare MCP addresses the way a person would: case-insensitive host, no
 *  trailing slash, no query or fragment. */
export function sameMcpUrl(a: string, b: string): boolean {
  const norm = (raw: string) => {
    try {
      const u = new URL(raw.trim());
      return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}`;
    } catch {
      return raw.trim().replace(/\/+$/, "");
    }
  };
  return norm(a) === norm(b);
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A connection that works can still be switched off. */
const withPause = (status: ConnectionStatus, enabled: boolean | undefined): ConnectionStatus =>
  status === "connected" && enabled === false ? "paused" : status;

/** Only a refused sign-in or key breaks a connection to an app's own server.
 *  Any other failure is one call that went wrong, and the next may work. */
const serverStatus = (
  { needsReauth, enabled }: Pick<McpServer, "needsReauth" | "enabled">,
  signedIn: boolean,
): ConnectionStatus =>
  withPause(needsReauth ? "needs_reconnect" : signedIn ? "connected" : "pending", enabled);

/** The person's own server for a vendor, matched on its saved address and how
 *  it signs in. A renamed row still matches; one that points somewhere else is
 *  no longer that vendor. */
function vendorServer(
  entry: LiveIntegration,
  servers: readonly McpServer[],
): McpServer | undefined {
  const { connect } = entry;
  if (connect.kind === "composio") return undefined;
  return servers.find(
    (server) =>
      !server.fromStore && server.authMode === connect.kind && sameMcpUrl(server.url, connect.url),
  );
}

function vendorConnection(server: McpServer, connect: LiveIntegration["connect"]): Connection {
  const signedIn =
    connect.kind === "headers"
      ? connect.fields.every(({ key }) =>
          server.headers.some((header) => header.hasValue && sameName(header.key, key)),
        )
      : server.oauthConnected;
  return {
    serverId: server.id,
    status: serverStatus(server, signedIn),
    error: server.lastError ?? null,
    connectedAt: server.lastConnectedAt ?? null,
    account: null,
    signIn: server.authMode === "oauth" ? "oauth" : "keys",
    canRevoke: false,
  };
}

function installConnection(item: InstalledIntegration, server: McpServer | undefined): Connection {
  const signedIn =
    (item.authMode !== "oauth" || item.oauthConnected) &&
    (!item.composioConnect || item.composioConnected);
  return {
    serverId: item.serverId,
    status: serverStatus(item, signedIn),
    error: item.lastError ?? null,
    connectedAt: server?.lastConnectedAt ?? null,
    account: null,
    signIn: item.composioConnect
      ? "composio"
      : item.authMode === "oauth"
        ? "oauth"
        : item.authMode === "apiKey"
          ? "keys"
          : null,
    canRevoke: false,
  };
}

/** The keys an installed listing takes. One that has since been unlisted still
 *  has its saved header names. */
function listingKeys(
  item: InstalledIntegration,
  listing: StoreIntegration | undefined,
  server: McpServer | undefined,
): ItemKeys | undefined {
  if (item.authMode !== "apiKey" || !server) return undefined;
  return {
    url: server.url,
    fields: listing?.authFields ?? server.headers.map(({ key }) => ({ key, label: key })),
    help: listing?.authInstructions,
  };
}

export function listIntegrations({
  entries = INTEGRATIONS,
  overview,
  store,
  installed,
  servers,
}: IntegrationSources): { apps: IntegrationItem[]; soon: ComingSoonItem[] } {
  const serverById = new Map(servers?.map((server) => [server.id, server]));
  const composioBySlug = new Map(
    overview?.connections.map((connection): [string, Connection] => [
      connection.toolkit,
      {
        serverId: connection.serverId,
        status: withPause(connection.status, serverById.get(connection.serverId)?.enabled),
        error: connection.error,
        connectedAt: connection.connectedAt,
        account: connection.account,
        signIn: "composio",
        canRevoke: connection.canRevoke,
      },
    ]),
  );
  const remindersBySlug = new Map<string, Revocation[]>();
  for (const reminder of overview?.revocations ?? []) {
    const list = remindersBySlug.get(reminder.toolkit);
    if (list) list.push(reminder);
    else remindersBySlug.set(reminder.toolkit, [reminder]);
  }

  const apps: IntegrationItem[] = [];
  const comingSoon: ComingSoonItem[] = [];

  const asksForMore = new Set(
    overview?.curated?.filter((card) => card.asksForMore).map((card) => card.slug),
  );
  const listedToolkits = new Set<string>();
  for (const entry of entries) {
    const { id, name, description, category } = entry;
    const logo: ItemLogo = { url: `/logos/${entry.logo.file}`, tile: entry.logo.tile ?? WHITE };
    if (entry.status === "coming-soon") {
      comingSoon.push({ id, name, description, category, logo });
      continue;
    }
    const { connect, note } = entry;
    const shared = { id, name, description, note, category, logo, verified: false };
    if (connect.kind === "composio") {
      const { toolkit } = connect;
      listedToolkits.add(toolkit);
      const connection = overview ? (composioBySlug.get(toolkit) ?? null) : undefined;
      const reminders = remindersBySlug.get(toolkit) ?? [];
      // Without a Composio key on the server, nothing new can connect.
      if (overview?.configured === false && !connection && reminders.length === 0) continue;
      apps.push({
        ...shared,
        note: asksForMore.has(toolkit) ? ASKS_FOR_MORE : note,
        connect: { via: "composio", toolkit },
        connection,
        reminders,
      });
      continue;
    }
    const server = servers && vendorServer(entry, servers);
    apps.push({
      ...shared,
      connect: connect.kind === "oauth" ? { via: "oauth", url: connect.url } : { via: "keys" },
      ...(connect.kind === "headers"
        ? { keys: { url: connect.url, fields: connect.fields, help: note } }
        : {}),
      connection: servers ? (server ? vendorConnection(server, connect) : null) : undefined,
      reminders: [],
    });
  }

  const listingByServer = new Map(
    store?.flatMap((listing) =>
      listing.installedServerId ? [[listing.installedServerId, listing] as const] : [],
    ),
  );
  for (const listing of store ?? []) {
    // One card per app: the registry's own entry wins until someone has
    // connected the listing.
    if (!listing.installedServerId && apps.some((app) => sameName(app.name, listing.name))) continue;
    if (listing.installedServerId && installed) continue;
    apps.push({
      id: `listing:${listing.id}`,
      name: listing.name,
      description: listing.description ?? "",
      category: listing.category ?? FALLBACK_CATEGORY,
      logo: { url: listing.logoUrl, svg: listing.iconSvg },
      verified: listing.verified,
      connect: { via: "listing", id: listing.id },
      connection: listing.installedServerId ? undefined : null,
      reminders: [],
    });
  }
  // Its card is the listing's, so it waits until we know which one that is.
  for (const item of store ? (installed ?? []) : []) {
    const listing = listingByServer.get(item.serverId);
    const server = serverById.get(item.serverId);
    apps.push({
      id: listing ? `listing:${listing.id}` : `server:${item.serverId}`,
      name: item.name,
      description: item.description ?? "",
      category: listing?.category ?? FALLBACK_CATEGORY,
      logo: { url: item.logoUrl, svg: item.iconSvg },
      verified: item.verified,
      connect: listing ? { via: "listing", id: listing.id } : null,
      keys: listingKeys(item, listing, server),
      connection: installConnection(item, server),
      reminders: [],
    });
  }

  // Connected through the wider catalog, or disconnected from it and still
  // being followed up.
  for (const { toolkit, name } of [...(overview?.connections ?? []), ...(overview?.revocations ?? [])]) {
    if (listedToolkits.has(toolkit)) continue;
    listedToolkits.add(toolkit);
    apps.push(
      catalogItem(
        { slug: toolkit, name, description: "", logoUrl: composioLogo(toolkit), categories: [] },
        composioBySlug.get(toolkit) ?? null,
        remindersBySlug.get(toolkit) ?? [],
      ),
    );
  }

  return {
    apps,
    soon: comingSoon.filter((entry) => !apps.some((app) => sameName(app.name, entry.name))),
  };
}

/** An app from Composio's wider catalog. */
export function catalogItem(
  card: ConnectorCard,
  connection: Connection | null = null,
  reminders: Revocation[] = [],
): IntegrationItem {
  return {
    id: `catalog:${card.slug}`,
    name: card.name,
    description: card.description,
    category: FALLBACK_CATEGORY,
    logo: { url: card.logoUrl, tile: WHITE },
    verified: false,
    connect: { via: "composio", toolkit: card.slug },
    notReady: card.notReady,
    connection,
    reminders,
  };
}

/** Whether the main list already has a catalog app, connected or coming soon. */
export function isListed(
  card: ConnectorCard,
  { apps, soon }: { apps: readonly IntegrationItem[]; soon: readonly ComingSoonItem[] },
): boolean {
  return (
    apps.some(
      (app) =>
        sameName(app.name, card.name) ||
        (app.connect?.via === "composio" && app.connect.toolkit === card.slug),
    ) || soon.some((entry) => entry.id === card.slug || sameName(entry.name, card.name))
  );
}

/** Every word has to appear somewhere in the app's name, text or category. */
export function matchesSearch(
  item: Pick<IntegrationItem, "name" | "description" | "category">,
  query: string,
): boolean {
  const text = `${item.name} ${item.description} ${item.category}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** The page's groups: the registry's categories, then the ones approved
 *  listings are filed under. */
export const groupApps = (apps: readonly IntegrationItem[]) =>
  groupByCategory(apps, [...INTEGRATION_CATEGORIES, ...STORE_CATEGORY_ORDER]);

/** Whether the person finished connecting it. Paused, or in need of a new
 *  sign-in, it still counts: they did connect it. */
export function isConnected({ connection }: Pick<IntegrationItem, "connection">): boolean {
  return connection != null && connection.status !== "pending";
}

/** The Connected view: what the person has connected, what they started to,
 *  then what they disconnected and FES AI is still following up. */
export const groupConnected = (apps: readonly IntegrationItem[]) =>
  [
    { title: "Connected", items: apps.filter(isConnected) },
    { title: "Not finished", items: apps.filter((app) => app.connection && !isConnected(app)) },
    {
      title: "Recently disconnected",
      items: apps.filter((app) => !app.connection && app.reminders.length > 0),
    },
  ].filter((group) => group.items.length > 0);

/** The person's own MCP servers: the ones that have no card. */
export function ownServers(
  servers: readonly McpServer[] | undefined,
  apps: readonly IntegrationItem[],
): McpServer[] {
  const onCards = new Set(apps.map((app) => app.connection?.serverId));
  return (servers ?? []).filter((server) => !server.fromStore && !onCards.has(server.id));
}

/** What the person can tag in a chat: each app and server they connected that
 *  works right now, by its saved name, which is what the chat calls it. */
export function mentionTargets({
  overview,
  installed,
  servers,
}: Pick<IntegrationSources, "overview" | "installed" | "servers">): MentionTarget[] {
  const { apps } = listIntegrations({ overview, installed, servers, store: [] });
  const appOf = new Map(apps.map((app) => [app.connection?.serverId, app]));
  return (servers ?? []).flatMap((server) => {
    const app = appOf.get(server.id);
    // Its row alone doesn't say whether the sign-in was ever finished.
    if (!app && server.fromStore) return [];
    const status =
      app?.connection?.status ??
      serverStatus(server, server.authMode !== "oauth" || server.oauthConnected);
    if (status !== "connected") return [];
    return {
      serverId: server.id,
      name: server.name,
      logoUrl: app?.logo.url ?? null,
      iconSvg: app?.logo.svg,
      tile: app?.logo.tile,
    };
  });
}

/** One of the person's own servers as a card, for when its list isn't there. */
export function ownServerItem(server: McpServer): IntegrationItem {
  const { id, name, authMode, headers } = server;
  return {
    id: `server:${id}`,
    name,
    description: "",
    category: FALLBACK_CATEGORY,
    logo: { url: null },
    verified: false,
    connect: null,
    connection: {
      serverId: id,
      status: serverStatus(server, authMode !== "oauth" || server.oauthConnected),
      error: server.lastError ?? null,
      connectedAt: server.lastConnectedAt ?? null,
      account: null,
      signIn: authMode === "oauth" ? "oauth" : headers.length > 0 ? "keys" : null,
      canRevoke: false,
    },
    reminders: [],
  };
}

/** Connections that worked once and don't now. */
export function needsAttention({ connection }: Pick<IntegrationItem, "connection">): boolean {
  return connection?.status === "needs_reconnect" || connection?.status === "error";
}
