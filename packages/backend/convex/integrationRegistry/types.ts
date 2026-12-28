/* One shape for every connector, whatever sits behind it. Plain data with no
   server imports, so the web app can read it too. */

import type { CatalogCategory } from "../connectors/categories";

/** The app's logo, on a white tile. The file is in apps/v2/public/logos, and
 *  docs/fes/integration-logos.md says where it came from. */
export type IntegrationLogo = {
  file: string;
  /** The tile's color, for a mark that doesn't show up on white. */
  tile?: string;
};

/** Where the connection comes from. Each app has one source: the first of these
 *  that works for us (David's order, docs/fes/connectors-config.md), and `why`
 *  says how we got there. No screen shows it, but
 *  it is in the JavaScript we serve, so nothing private goes in it. FES data is
 *  built into chat, so it has no entry. */
export type IntegrationSource = {
  from:
    /** Composio, which runs the sign-in and the tools. */
    | "composio"
    /** The vendor's own MCP server. */
    | "vendor"
    /** A server we build. */
    | "ours";
  why: string;
};

/** One key a person pastes: the header it is sent in, and what the vendor calls it. */
export type IntegrationKeyField = { key: string; label: string };

/** How a person connects it. */
export type IntegrationConnect =
  /** Composio's hosted sign-in. `tools` limits the connection to those tools;
   *  without it the connection has every tool the app offers. */
  | { kind: "composio"; toolkit: string; tools?: string[] }
  /** An MCP server with its own sign-in. */
  | { kind: "oauth"; url: string }
  /** An MCP server that takes keys the person pastes, one per field. */
  | { kind: "headers"; url: string; fields: IntegrationKeyField[] };

type IntegrationDetails = {
  id: string;
  name: string;
  /** One line on what chat can do with it. */
  description: string;
  /** Composio's category that fits best. For an app in Composio's own catalog,
   *  the page goes by where Composio has it. */
  category: CatalogCategory;
  logo: IntegrationLogo;
  source: IntegrationSource;
};

export type LiveIntegration = IntegrationDetails & {
  status: "live";
  connect: IntegrationConnect;
  /** What the person should know before connecting: what they need from the
   *  vendor, or what its sign-in will ask for (connectors/appAccess.ts). */
  note?: string;
};

/** Listed, but not connectable: it carries no address, so nothing can link to it.
 *  "coming-soon" is one we're about to add. "not-available" is one nobody is
 *  working on (levels 3 and 4 in docs/fes/connectors-config.md). */
export type UnavailableIntegration = IntegrationDetails & {
  status: "coming-soon" | "not-available";
};

export type IntegrationEntry = LiveIntegration | UnavailableIntegration;
