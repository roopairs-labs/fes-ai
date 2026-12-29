import type { CatalogCategory } from "@whirl/backend/convex/connectors/categories";
import { INTEGRATIONS } from "@whirl/backend/convex/integrationRegistry/entries";
import type {
  IntegrationEntry,
  IntegrationKeyField,
  LiveIntegration,
} from "@whirl/backend/convex/integrationRegistry/types";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import type { ConnectorCard, ConnectorsOverview, Revocation } from "./connectors-data";
import type { MentionTarget } from "./integrations";
import type { InstalledIntegration, StoreIntegration } from "./integrations-data";
import type { McpServer } from "./mcp-servers";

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
  /** Its sign-in asks for more than usual, which `note` says. */
  asksForMore?: boolean;
  /** Composio's categories it sits in. None when all we know is its name. */
  categories: readonly CatalogCategory[];
  /** How people connect it, in plain words: "OAuth", "API key". */
  signIn?: string;
  logo: ItemLogo;
  verified: boolean;
  /** Null for a listing that was taken down after the person connected it, and
   *  for an app of ours that nobody can connect yet. */
  connect: ItemConnect | null;
  keys?: ItemKeys;
  /** Nobody can connect it yet, so it has no Connect button. */
  notReady?: boolean;
  /** Null when not connected, undefined until we know. */
  connection: Connection | null | undefined;
  /** Disconnects FES AI is still following up at the app, newest first. */
  reminders: Revocation[];
};

export type ComingSoonItem = Pick<IntegrationItem, "id" | "name" | "description" | "categories" | "logo">;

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

/** Composio's category for each of the store's shelves (store-categories.ts).
 *  "Everything else" has none. */
const CATEGORY_OF_SHELF: Readonly<Record<string, CatalogCategory>> = {
  Productivity: "Productivity & Project Management",
  "Developer tools": "Developer Tools & DevOps",
  "Data & analytics": "Data & Analytics",
  "Docs & knowledge": "Document & File Management",
  Communication: "Collaboration & Communication",
  "Media & design": "Design & Creative Tools",
  "Business & finance": "Finance & Accounting",
  "Search & web": "Data & Analytics",
};

const shelfCategories = (shelf: string | null | undefined): CatalogCategory[] => {
  const category = shelf ? CATEGORY_OF_SHELF[shelf] : undefined;
  return category ? [category] : [];
};

/** How people connect a listing. Composio's own answer isn't in it. */
const listingSignIn = ({
  authMode,
  composioConnect,
}: Pick<StoreIntegration, "authMode" | "composioConnect">): string | undefined =>
  composioConnect
    ? undefined
    : authMode === "oauth"
      ? "OAuth"
      : authMode === "apiKey"
        ? "API key"
        : "No sign-in";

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

const nameKey = (name: string) => name.trim().toLowerCase();
const sameName = (a: string, b: string) => nameKey(a) === nameKey(b);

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

  const curated = new Map(overview?.curated?.map((card) => [card.slug, card]));
  const listedToolkits = new Set<string>();
  for (const entry of entries) {
    const { id, name, description } = entry;
    const categories = [entry.category];
    const logo: ItemLogo = { url: `/logos/${entry.logo.file}`, tile: entry.logo.tile ?? WHITE };
    const shared = { id, name, description, categories, logo, verified: false };
    if (entry.status !== "live") {
      if (entry.status === "coming-soon") comingSoon.push({ id, name, description, categories, logo });
      else apps.push({ ...shared, connect: null, notReady: true, connection: null, reminders: [] });
      continue;
    }
    const { connect, note } = entry;
    if (connect.kind === "composio") {
      const { toolkit } = connect;
      listedToolkits.add(toolkit);
      const connection = overview ? (composioBySlug.get(toolkit) ?? null) : undefined;
      const reminders = remindersBySlug.get(toolkit) ?? [];
      // Without a Composio key on the server, nothing new can connect.
      if (overview?.configured === false && !connection && reminders.length === 0) continue;
      apps.push({
        ...shared,
        note: curated.get(toolkit)?.asksForMore ? ASKS_FOR_MORE : note,
        asksForMore: curated.get(toolkit)?.asksForMore,
        signIn: curated.get(toolkit)?.signIn,
        connect: { via: "composio", toolkit },
        connection,
        reminders,
      });
      continue;
    }
    const server = servers && vendorServer(entry, servers);
    apps.push({
      ...shared,
      note,
      signIn: connect.kind === "oauth" ? "OAuth" : "API key",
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
      categories: shelfCategories(listing.category),
      signIn: listingSignIn(listing),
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
      categories: shelfCategories(listing?.category),
      signIn: listingSignIn(item),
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
  const signInOf = new Map(overview?.connections.map(({ toolkit, signIn }) => [toolkit, signIn]));
  for (const { toolkit, name } of [...(overview?.connections ?? []), ...(overview?.revocations ?? [])]) {
    if (listedToolkits.has(toolkit)) continue;
    listedToolkits.add(toolkit);
    apps.push(
      catalogItem(
        {
          slug: toolkit,
          name,
          description: "",
          logoUrl: composioLogo(toolkit),
          categories: [],
          signIn: signInOf.get(toolkit),
        },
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

/** An app from Composio's catalog. Which categories it is in stays on the
 *  server, which pages through one at a time. */
export function catalogItem(
  card: ConnectorCard,
  connection: Connection | null = null,
  reminders: Revocation[] = [],
): IntegrationItem {
  return {
    id: `catalog:${card.slug}`,
    name: card.name,
    description: card.description,
    categories: [],
    signIn: card.signIn,
    logo: { url: card.logoUrl, tile: WHITE },
    verified: false,
    connect: { via: "composio", toolkit: card.slug },
    notReady: card.notReady,
    connection,
    reminders,
  };
}

type Listed = { apps: readonly IntegrationItem[]; soon: readonly ComingSoonItem[] };

const inCategory = (
  { categories }: Pick<IntegrationItem, "categories">,
  category: CatalogCategory | null,
) => category === null || categories.includes(category);

/** The cards for a run of Composio's catalog. An app we wrote up or the person
 *  connected keeps its own card, and one that connects some other way (its own
 *  server, a listing) isn't here at all, since it already has its place. */
function catalogCards(cards: readonly ConnectorCard[], { apps, soon }: Listed): IntegrationItem[] {
  const bySlug = new Map<string, IntegrationItem>();
  const elsewhere = new Set(soon.map(({ name }) => nameKey(name)));
  for (const app of apps) {
    if (app.connect?.via === "composio") bySlug.set(app.connect.toolkit, app);
    else elsewhere.add(nameKey(app.name));
  }
  return cards.flatMap((card) => {
    const own = bySlug.get(card.slug);
    if (own) {
      return { ...own, description: own.description || card.description, signIn: own.signIn ?? card.signIn };
    }
    return elsewhere.has(nameKey(card.name)) ? [] : catalogItem(card);
  });
}

/** One category, or every app: Composio's, most used first, as far as the
 *  person has loaded them. Apps that aren't in Composio have no place in that
 *  order, so they come right after the first `lead` of its apps, where loading
 *  more doesn't move them. Before the catalog is first saved, the page has only
 *  the apps it knows. */
export function browseApps(
  cards: readonly ConnectorCard[],
  listed: Listed,
  category: CatalogCategory | null,
  lead: number,
): IntegrationItem[] {
  const here = listed.apps.filter((app) => inCategory(app, category));
  if (cards.length === 0) return here;
  const others = here.filter((app) => app.connect?.via !== "composio");
  return [
    ...catalogCards(cards.slice(0, lead), listed),
    ...others,
    ...catalogCards(cards.slice(lead), listed),
  ];
}

/** What a search found: the apps the page knows already, which show at once,
 *  then the rest of the catalog's. */
export function searchApps(
  cards: readonly ConnectorCard[],
  listed: Listed,
  query: string,
): IntegrationItem[] {
  const known = listed.apps.filter((app) => matchesSearch(app, query));
  const shown = new Set(known.map(({ id }) => id));
  return [...known, ...catalogCards(cards, listed).filter(({ id }) => !shown.has(id))];
}

export const comingSoonIn = (
  soon: readonly ComingSoonItem[],
  category: CatalogCategory | null,
): ComingSoonItem[] => soon.filter((entry) => inCategory(entry, category));

/** Every word has to appear somewhere in the app's name, text or category. */
export function matchesSearch(
  item: Pick<IntegrationItem, "name" | "description" | "categories">,
  query: string,
): boolean {
  const text = `${item.name} ${item.description} ${item.categories.join(" ")}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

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
export function mentionTargets(
  { overview, installed, servers }: Pick<IntegrationSources, "overview" | "installed" | "servers">,
  locks?: { connectedApps: boolean; customServers: boolean },
): MentionTarget[] {
  const { apps } = listIntegrations({ overview, installed, servers, store: [] });
  const appOf = new Map(apps.map((app) => [app.connection?.serverId, app]));
  return (servers ?? []).flatMap((server) => {
    const app = appOf.get(server.id);
    if (app ? locks?.connectedApps : locks?.customServers) return [];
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
    categories: [],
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
