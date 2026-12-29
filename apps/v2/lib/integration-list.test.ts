// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import {
  browseApps,
  catalogItem,
  comingSoonIn,
  groupConnected,
  isConnected,
  listIntegrations,
  matchesSearch,
  mentionTargets,
  needsAttention,
  ownServerItem,
  ownServers,
  searchApps,
  type IntegrationSources,
} from "./integration-list";
import type { ConnectorCard } from "./connectors-data";
import type { InstalledIntegration, StoreIntegration } from "./integrations-data";
import type { McpServer } from "./mcp-servers";

const MAINTAINX = "https://mcp.maintainx.com/mcp";

type Overview = NonNullable<IntegrationSources["overview"]>;

const serverId = (value: string) => value as Id<"mcpServers">;

const server = (patch: Partial<McpServer> = {}): McpServer => ({
  id: serverId("server"),
  name: "MaintainX",
  url: MAINTAINX,
  enabled: true,
  fromStore: false,
  authMode: "oauth",
  headers: [],
  oauthConnected: true,
  needsReauth: false,
  updatedAt: 0,
  ...patch,
});

const composio = (
  toolkit: string,
  patch: Partial<Overview["connections"][number]> = {},
): Overview["connections"][number] => ({
  serverId: serverId(`${toolkit}-row`),
  toolkit,
  name: toolkit,
  status: "connected",
  error: null,
  connectedAt: null,
  account: null,
  canRevoke: true,
  ...patch,
});

const reminder = (toolkit: string, name: string): Overview["revocations"][number] => ({
  cleanupId: `${toolkit}-cleanup` as Id<"composioCleanup">,
  toolkit,
  name,
  state: "failed",
  at: 0,
});

const listing = (patch: Partial<StoreIntegration> = {}): StoreIntegration => ({
  id: "listing" as Id<"integrations">,
  name: "Acme Parts",
  category: null,
  verified: true,
  logoUrl: null,
  bannerUrl: null,
  authMode: "oauth",
  authFields: [],
  toolCount: 3,
  composioConnect: false,
  installedServerId: null,
  installedConnected: false,
  ...patch,
});

const installed = (patch: Partial<InstalledIntegration> = {}): InstalledIntegration => ({
  serverId: serverId("acme-row"),
  name: "Acme Parts",
  verified: true,
  logoUrl: null,
  authMode: "oauth",
  enabled: true,
  oauthConnected: true,
  composioConnect: false,
  composioConnected: false,
  needsReauth: false,
  ...patch,
});

const overview = (patch: Partial<Overview> = {}): Overview => ({
  configured: true,
  connections: [],
  revocations: [],
  ...patch,
});

const list = (patch: Partial<IntegrationSources> = {}) =>
  listIntegrations({ overview: overview(), store: [], installed: [], servers: [], ...patch });

/** The one card for an app. Fails when there are two, or none. */
function card(name: string, patch: Partial<IntegrationSources> = {}) {
  const found = list(patch).apps.filter((app) => app.name === name);
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe("before anything is connected", () => {
  test("every app offers Connect or says it can't yet, and none looks connected", () => {
    const { apps } = list();
    expect(apps.length).toBeGreaterThan(0);
    for (const app of apps) {
      expect(app.connect === null).toBe(app.notReady === true);
      expect(app.connection).toBeNull();
    }
  });

  test("coming soon apps are kept apart", () => {
    const { apps, soon } = list();
    expect(soon.map(({ name }) => name)).toEqual(["Roopairs"]);
    expect(apps.some(({ name }) => name === "Roopairs")).toBe(false);
  });

  test("apps nobody is working on say so, and Square connects through Composio", () => {
    const { apps } = list();
    expect(apps.filter((app) => app.notReady).map(({ name }) => name)).toEqual([
      "Ecotrak",
      "ServiceChannel",
      "Corrigo",
      "UpKeep",
      "Toast",
    ]);
    expect(card("Square").connect).toEqual({ via: "composio", toolkit: "square" });
  });

  test("each says how people connect it", () => {
    const curated = [{ slug: "gmail", name: "Gmail", description: "", logoUrl: null, categories: [], signIn: "OAuth" }];
    expect(card("Gmail", { overview: overview({ curated }) }).signIn).toBe("OAuth");
    expect(card("MaintainX").signIn).toBe("OAuth");
    expect(card("Limble").signIn).toBe("API key");
    expect(card("Ecotrak").signIn).toBeUndefined();
    expect(card("Acme Parts", { store: [listing({ authMode: "none" })] }).signIn).toBe("No sign-in");
  });

  test("a connection is unknown, not missing, until the server answers", () => {
    const waiting = { overview: undefined, servers: undefined };
    expect(card("Gmail", waiting).connection).toBeUndefined();
    expect(card("MaintainX", waiting).connection).toBeUndefined();
  });
});

describe("an app with its own MCP server", () => {
  test("a renamed connection is still that app's", () => {
    const { connection } = card("MaintainX", { servers: [server({ name: "Our CMMS" })] });
    expect(connection).toMatchObject({ serverId: "server", status: "connected", signIn: "oauth" });
  });

  test("a trailing slash or a capital in the host is the same address", () => {
    const servers = [server({ url: "https://MCP.maintainx.com/mcp/" })];
    expect(card("MaintainX", { servers }).connection?.status).toBe("connected");
  });

  test("a server that points somewhere else isn't", () => {
    const servers = [server({ url: "https://example.com/mcp" })];
    expect(card("MaintainX", { servers }).connection).toBeNull();
  });

  test("nor is one that signs in another way, or an approved listing's", () => {
    expect(card("MaintainX", { servers: [server({ authMode: "headers" })] }).connection).toBeNull();
    expect(card("MaintainX", { servers: [server({ fromStore: true })] }).connection).toBeNull();
  });

  test("its state says what is wrong first", () => {
    const status = (patch: Partial<McpServer>) =>
      card("MaintainX", { servers: [server(patch)] }).connection?.status;
    expect(status({ oauthConnected: false })).toBe("pending");
    expect(status({ enabled: false })).toBe("paused");
    expect(status({ needsReauth: true, lastError: "401", enabled: false })).toBe("needs_reconnect");
  });

  test("one failed call doesn't break it, only a refused sign-in does", () => {
    const failed = card("MaintainX", { servers: [server({ lastError: "HTTP 502" })] });
    expect(failed.connection).toMatchObject({ status: "connected", error: "HTTP 502" });
    expect(needsAttention(failed)).toBe(false);
    const refused = card("MaintainX", { servers: [server({ lastError: "HTTP 401", needsReauth: true })] });
    expect(needsAttention(refused)).toBe(true);
  });

  test("with keys, it is connected once every key it asks for is saved", () => {
    const limble = (...saved: string[]) =>
      card("Limble", {
        servers: [
          server({
            url: "https://mcp.limblecmms.com/mcp",
            authMode: "headers",
            headers: saved.map((key) => ({ key, hasValue: true })),
          }),
        ],
      });
    const keys = ["Limble-Client-ID", "Limble-Client-Secret"];
    expect(limble().keys?.fields.map(({ key }) => key)).toEqual(keys);
    expect(limble("Limble-Client-ID").connection).toMatchObject({ status: "pending", signIn: "keys" });
    expect(limble(...keys).connection).toMatchObject({ status: "connected", signIn: "keys" });
  });
});

describe("an app through Composio", () => {
  test("a connection that was switched off is paused", () => {
    const { connection } = card("Gmail", {
      overview: overview({ connections: [composio("gmail")] }),
      servers: [server({ id: serverId("gmail-row"), fromStore: true, enabled: false })],
    });
    expect(connection?.status).toBe("paused");
  });

  test("its card says which account signed in, once Composio has", () => {
    const connections = [composio("gmail", { account: "sam@example.com" }), composio("airtable")];
    const patch = { overview: overview({ connections }) };
    expect(card("Gmail", patch).connection?.account).toBe("sam@example.com");
    expect(card("Airtable", patch).connection?.account).toBeNull();
  });

  test("its card says what the sign-in asks for, and says so when that is more than usual", () => {
    const curated = [{ slug: "gmail", asksForMore: true }].map((patch) => ({
      name: "Gmail",
      description: "",
      logoUrl: null,
      categories: [],
      ...patch,
    }));
    expect(card("Gmail").note).toContain("full access to your email");
    expect(card("Gmail", { overview: overview({ curated }) }).note).toContain("asks for more than FES AI uses");
    expect(card("Outlook", { overview: overview({ curated }) }).note).toContain("Microsoft will ask");
  });

  test("a disconnect still being followed up stays on the card", () => {
    const gmail = card("Gmail", { overview: overview({ revocations: [reminder("gmail", "Gmail")] }) });
    expect(gmail.connection).toBeNull();
    expect(gmail.reminders).toHaveLength(1);
  });

  test("without Composio set up, only what is already connected shows", () => {
    const off = overview({ configured: false, connections: [composio("gmail")] });
    const names = list({ overview: off }).apps.map(({ name }) => name);
    expect(names).toContain("Gmail");
    expect(names).toContain("MaintainX");
    expect(names).not.toContain("Slack");
  });

  test("an app connected from the wider catalog has one card, even with a reminder", () => {
    const jira = card("Jira", {
      overview: overview({
        connections: [composio("jira", { name: "Jira" })],
        revocations: [reminder("jira", "Jira")],
      }),
    });
    expect(jira.connection?.status).toBe("connected");
    expect(jira.reminders).toHaveLength(1);
  });

  test("a coming soon app someone already connected isn't also coming soon", () => {
    const connected = overview({ connections: [composio("roopairs", { name: "Roopairs" })] });
    expect(card("Roopairs", { overview: connected }).connection?.status).toBe("connected");
    expect(list({ overview: connected }).soon.some(({ name }) => name === "Roopairs")).toBe(false);
  });
});

describe("an approved listing", () => {
  test("opens its own dialog, in no category until it has one", () => {
    expect(card("Acme Parts", { store: [listing()] })).toMatchObject({
      connect: { via: "listing", id: "listing" },
      connection: null,
      categories: [],
    });
    const filed = card("Acme Parts", { store: [listing({ category: "Business & finance" })] });
    expect(filed.categories).toEqual(["Finance & Accounting"]);
  });

  test("isn't a second card for an app we list ourselves", () => {
    expect(card("Gmail", { store: [listing({ name: "gmail " })] }).connect?.via).toBe("composio");
  });

  test("shows its connection on the same card once added", () => {
    const acme = card("Acme Parts", {
      store: [listing({ installedServerId: serverId("acme-row") })],
      installed: [installed({ needsReauth: true })],
    });
    expect(acme.id).toBe("listing:listing");
    expect(acme.connection).toMatchObject({ status: "needs_reconnect", signIn: "oauth" });
  });

  test("waits for the listings, so it doesn't show twice while the page loads", () => {
    const { apps } = list({ store: null, installed: [installed()] });
    expect(apps.some(({ name }) => name === "Acme Parts")).toBe(false);
  });

  test("one failed call doesn't break it", () => {
    const acme = card("Acme Parts", { installed: [installed({ lastError: "Timed out" })] });
    expect(acme.connection).toMatchObject({ status: "connected", error: "Timed out" });
    expect(needsAttention(acme)).toBe(false);
  });

  test("one that was taken down can still be disconnected, but not added again", () => {
    const acme = card("Acme Parts", { installed: [installed()] });
    expect(acme.connect).toBeNull();
    expect(acme.connection?.serverId).toBe(serverId("acme-row"));
  });
});

describe("logos", () => {
  test("our own list shows the ones we bundle, on a tile", () => {
    expect(card("Gmail").logo).toEqual({ url: "/logos/gmail.svg", tile: "#fff" });
    expect(card("Limble").logo).toEqual({ url: "/logos/limble.svg", tile: "#040723" });
    expect(card("Square").logo).toEqual({
      url: "/logos/square.svg",
      tile: "#fff",
    });
  });

  test("a listing's own picture fills its card", () => {
    const { logo } = card("Acme Parts", { store: [listing({ logoUrl: "https://files.test/acme.png" })] });
    expect(logo.url).toBe("https://files.test/acme.png");
    expect(logo.tile).toBeUndefined();
  });

  test("an app from the wider catalog keeps its logo once connected", () => {
    const connections = [composio("jira", { name: "Jira" })];
    expect(card("Jira", { overview: overview({ connections }) }).logo).toEqual({
      url: "https://logos.composio.dev/api/jira",
      tile: "#fff",
    });
  });
});

describe("finding an app", () => {
  test("every word has to match, in any order, across name, text and category", () => {
    const gmail = card("Gmail");
    expect(matchesSearch(gmail, "GMAIL")).toBe(true);
    expect(matchesSearch(gmail, "communication gmail")).toBe(true);
    expect(matchesSearch(gmail, "gmail invoices")).toBe(false);
    expect(matchesSearch(gmail, "")).toBe(true);
  });

  test("an app nobody can connect yet says so on its card", () => {
    const jobber = { slug: "jobber", name: "Jobber", description: "", logoUrl: null, categories: [] };
    expect(catalogItem({ ...jobber, notReady: true }).notReady).toBe(true);
    expect(catalogItem(jobber).notReady).toBeFalsy();
  });
});

describe("Composio's catalog", () => {
  const app = (slug: string, patch: Partial<ConnectorCard> = {}): ConnectorCard => ({
    slug,
    name: slug,
    description: `About ${slug}.`,
    logoUrl: null,
    categories: [],
    signIn: "API key",
    ...patch,
  });
  const names = (items: { name: string }[]) => items.map(({ name }) => name);

  test("keeps Composio's order, and an app we wrote up keeps its own card", () => {
    const items = browseApps([app("github"), app("gmail"), app("jira")], list(), "CRM", 24);
    expect(names(items)).toEqual(["github", "Gmail", "jira"]);
    expect(items[1]).toMatchObject({
      logo: { url: "/logos/gmail.svg" },
      note: expect.stringContaining("Google will ask"),
      signIn: "API key",
    });
  });

  test("apps that aren't in it come after the first page, and stay there as more loads", () => {
    const cards = [app("github"), app("jira"), app("asana"), app("linear")];
    const first = names(browseApps(cards.slice(0, 2), list(), null, 2));
    const more = names(browseApps(cards, list(), null, 2));
    expect(first.slice(0, 3)).toEqual(["github", "jira", "MaintainX"]);
    expect(first).toContain("Limble");
    expect(more).toEqual([...first, "asana", "linear"]);
  });

  test("a category has only its own of them", () => {
    const store = [listing({ category: "Communication" })];
    const items = browseApps([app("jira")], list({ store }), "Collaboration & Communication", 24);
    expect(names(items)).toEqual(["jira", "Acme Parts"]);
    expect(comingSoonIn(list().soon, "CRM")).toEqual([]);
    expect(names(comingSoonIn(list().soon, "Productivity & Project Management"))).toEqual(["Roopairs"]);
  });

  test("an app that is also somewhere else shows once, with the connection people use today", () => {
    const items = browseApps([app("maintainx", { name: "Maintainx" }), app("jira")], list(), null, 24);
    expect(items.filter(({ name }) => name.toLowerCase() === "maintainx").map(({ connect }) => connect)).toEqual([
      { via: "oauth", url: MAINTAINX },
    ]);
  });

  test("a connected app shows its connection in its place", () => {
    const connections = [composio("jira", { name: "Jira" })];
    const [, jira] = browseApps([app("github"), app("jira")], list({ overview: overview({ connections }) }), "CRM", 24);
    expect(jira?.connection?.status).toBe("connected");
    expect(jira?.description).toBe("About jira.");
  });

  test("a search has the page's own matches first, and each app once", () => {
    const cards = [app("google_docs"), app("gmail"), app("googledrive")];
    expect(names(searchApps(cards, list(), "google"))).toEqual([
      "Google Calendar",
      "Google Sheets",
      "Google Drive",
      "google_docs",
      "Gmail",
    ]);
    expect(names(searchApps([], list(), "limble"))).toEqual(["Limble"]);
  });

  test("before the first copy is saved, the page has the apps we wrote up", () => {
    const listed = list();
    expect(browseApps([], listed, null, 24)).toEqual(listed.apps);
    expect(names(browseApps([], listed, "CRM", 24))).toEqual(["HubSpot", "Salesforce"]);
  });
});

describe("what the person already has", () => {
  test("an app they disconnected is no longer under Connected, but still followed up", () => {
    const { apps } = list({
      overview: overview({
        connections: [composio("gmail")],
        revocations: [reminder("slack", "Slack")],
      }),
    });
    const groups = groupConnected(apps).map(({ title, items }) => [title, items.map(({ name }) => name)]);
    expect(groups).toEqual([
      ["Connected", ["Gmail"]],
      ["Recently disconnected", ["Slack"]],
    ]);
    expect(groupConnected(list().apps)).toEqual([]);
  });

  test("an app they never finished signing in to has a group of its own", () => {
    const { apps } = list({
      overview: overview({ connections: [composio("gmail"), composio("slack", { status: "pending" })] }),
      servers: [server({ oauthConnected: false })],
    });
    const groups = groupConnected(apps).map(({ title, items }) => [title, items.map(({ name }) => name)]);
    expect(groups).toEqual([
      ["Connected", ["Gmail"]],
      ["Not finished", expect.arrayContaining(["Slack", "MaintainX"])],
    ]);
  });

  test("a server of their own is connected once there's nothing left to sign in to", () => {
    const connected = (patch: Partial<McpServer>) => isConnected(ownServerItem(server(patch)));
    expect(connected({ authMode: "headers", oauthConnected: false })).toBe(true);
    expect(connected({})).toBe(true);
    expect(connected({ oauthConnected: false })).toBe(false);
    // They did connect these, and one of them needs a new sign-in.
    expect(connected({ enabled: false })).toBe(true);
    expect(connected({ needsReauth: true, oauthConnected: false })).toBe(true);
  });

  test("their own servers are the ones without a card", () => {
    const servers = [
      server(),
      server({ id: serverId("own"), name: "Ours", url: "https://example.com/mcp" }),
      server({ id: serverId("acme-row"), name: "Acme Parts", fromStore: true }),
    ];
    const { apps } = list({ servers });
    expect(ownServers(servers, apps).map(({ name }) => name)).toEqual(["Ours"]);
    expect(ownServers(undefined, apps)).toEqual([]);
  });
});

describe("what the person can tag in a chat", () => {
  const targets = (patch: Partial<IntegrationSources>) =>
    mentionTargets({ overview: overview(), installed: [], servers: [], ...patch });
  const names = (patch: Partial<IntegrationSources>) => targets(patch).map(({ name }) => name);
  /** How the server lists an app connected through Composio or the store. */
  const saved = (id: string, name: string, patch: Partial<McpServer> = {}) =>
    server({
      id: serverId(id),
      name,
      url: "https://example.com/mcp",
      authMode: "headers",
      fromStore: true,
      ...patch,
    });
  const own = (name: string, patch: Partial<McpServer> = {}) =>
    saved(name, name, { fromStore: false, ...patch });

  test("an app they signed in to, with its logo", () => {
    const servers = [saved("gmail-row", "Gmail")];
    const connections = [composio("gmail")];
    expect(targets({ servers, overview: overview({ connections }) })).toEqual([
      {
        serverId: serverId("gmail-row"),
        name: "Gmail",
        logoUrl: "/logos/gmail.svg",
        iconSvg: undefined,
        tile: "#fff",
      },
    ]);
  });

  test("not one whose sign-in never finished or stopped working, or that is paused", () => {
    const servers = [
      saved("gmail-row", "Gmail"),
      saved("slack-row", "Slack"),
      saved("notion-row", "Notion"),
      saved("hubspot-row", "HubSpot", { enabled: false }),
    ];
    const connections = [
      composio("gmail"),
      composio("slack", { status: "pending" }),
      composio("notion", { status: "needs_reconnect" }),
      composio("hubspot"),
    ];
    expect(names({ servers, overview: overview({ connections }) })).toEqual(["Gmail"]);
    expect(names({ servers, overview: undefined })).toEqual([]);
  });

  test("an app with its own server goes by the name they gave it", () => {
    const servers = [server({ name: "Our work orders" })];
    expect(targets({ servers })).toMatchObject([
      { name: "Our work orders", logoUrl: "/logos/maintainx.png" },
    ]);
  });

  test("an approved listing", () => {
    const servers = [saved("acme-row", "Acme Parts")];
    expect(names({ servers, installed: [installed()] })).toEqual(["Acme Parts"]);
    expect(names({ servers, installed: [installed({ oauthConnected: false })] })).toEqual([]);
  });

  test("the saved capability decides mentions without changing card branding", () => {
    const servers = [
      own("Catalog app", { url: "https://MCP.maintainx.com/mcp/?region=test", capability: "connectedApps" }),
      saved("acme-row", "Edited Store install", { capability: "customServers" }),
    ];
    const sources = { overview: overview(), installed: [installed()], servers };
    const namesWith = (connectedApps: boolean, customServers: boolean) =>
      mentionTargets(sources, { connectedApps, customServers }).map(({ name }) => name);
    expect(namesWith(false, false)).toEqual(["Catalog app", "Edited Store install"]);
    expect(namesWith(true, false)).toEqual(["Edited Store install"]);
    expect(namesWith(false, true)).toEqual(["Catalog app"]);
    expect(mentionTargets(sources, { connectedApps: true, customServers: false })[0]!.logoUrl)
      .toBe(installed().logoUrl);
  });

  test("their own servers, without a logo, once they can sign in", () => {
    const servers = [
      own("Shop directory"),
      own("Paused", { enabled: false }),
      own("Signed in", { authMode: "oauth" }),
      own("Never signed in", { authMode: "oauth", oauthConnected: false }),
      own("Expired", { authMode: "oauth", needsReauth: true }),
    ];
    expect(names({ servers })).toEqual(["Shop directory", "Signed in"]);
    expect(targets({ servers })[0]!.logoUrl).toBeNull();
  });
});

test("only a connection that stopped working needs attention", () => {
  const withStatus = (status: "connected" | "pending" | "needs_reconnect" | "error") => ({
    ...catalogItem({ slug: "jira", name: "Jira", description: "", logoUrl: null, categories: [] }),
    connection: { ...card("Gmail", { overview: overview({ connections: [composio("gmail")] }) }).connection!, status },
  });
  expect(needsAttention(withStatus("needs_reconnect"))).toBe(true);
  expect(needsAttention(withStatus("error"))).toBe(true);
  expect(needsAttention(withStatus("connected"))).toBe(false);
  expect(needsAttention(withStatus("pending"))).toBe(false);
  expect(needsAttention({ connection: null })).toBe(false);
});
