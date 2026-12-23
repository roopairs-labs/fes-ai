/* Facility software presets for Settings > Integrations: the work order and
   maintenance systems restaurants run on, prefilled so connecting one is a
   single click through the regular custom MCP server flow (the row is a
   normal `mcpServers` row; any credential goes through its encrypted path).

   A preset only gets a Connect button once its vendor's official MCP URL
   and sign-in were checked live. Everything else is "Coming soon" with no
   link. Evidence for each entry: docs/fes/facility-software-mcp.md. */

import type { McpServer } from "@/lib/mcp-servers";

export type FacilityPreset = {
  id: string;
  name: string;
  description: string;
  /** Tabler icon key, resolved by the card (keeps this file JSX-free). */
  icon: "tool" | "clipboard" | "building" | "receipt";
} & (
  | {
      /** Official MCP with OAuth + open client registration: one click. */
      kind: "oauth";
      url: string;
      note?: string;
    }
  | {
      /** Official MCP that takes API keys as headers: prefilled form. */
      kind: "headers";
      url: string;
      headerKeys: string[];
      note?: string;
    }
  | {
      /** Not connectable yet. `reason` says why, in plain words. */
      kind: "soon";
      reason: string;
    }
);

export const FACILITY_PRESETS: readonly FacilityPreset[] = [
  {
    id: "maintainx",
    name: "MaintainX",
    description: "Read work orders, requests, assets, parts and PMs.",
    icon: "clipboard",
    kind: "oauth",
    url: "https://mcp.maintainx.com/mcp",
    note: "Read only. Needs a MaintainX plan with MaintainX Assist.",
  },
  {
    id: "fmx",
    name: "FMX",
    description: "Work requests, equipment, inventory and PMs.",
    icon: "clipboard",
    kind: "oauth",
    url: "https://mcp.iris.gofmx.com/mcp/tools/mcp",
    note: "Early access. Ask your FMX account owner if it is on for you.",
  },
  {
    id: "limble",
    name: "Limble",
    description: "Tasks, work orders, assets, parts and vendors.",
    icon: "tool",
    kind: "headers",
    url: "https://mcp.limblecmms.com/mcp",
    headerKeys: ["Limble-Client-ID", "Limble-Client-Secret"],
    note: "Paste the Client ID and Client Secret of a Limble API key (a Limble Super User creates these).",
  },
  {
    id: "ecotrak",
    name: "Ecotrak",
    description: "Find assets, try troubleshooting steps, create work orders.",
    icon: "tool",
    kind: "soon",
    reason: "Waiting on Ecotrak to approve FES AI's sign-in address.",
  },
  {
    id: "servicechannel",
    name: "ServiceChannel",
    description: "Find and create work orders, notes and status.",
    icon: "building",
    kind: "soon",
    reason: "No official MCP yet. We're planning our own connector.",
  },
  {
    id: "square",
    name: "Square",
    description: "Locations, team, orders and catalog.",
    icon: "receipt",
    kind: "soon",
    reason: "Waiting on Square to approve FES AI's sign-in address.",
  },
  {
    id: "upkeep",
    name: "UpKeep",
    description: "Work orders, assets and parts.",
    icon: "clipboard",
    kind: "soon",
    reason: "No official MCP yet.",
  },
  {
    id: "toast",
    name: "Toast",
    description: "Locations, hours, sales and who is on shift.",
    icon: "receipt",
    kind: "soon",
    reason: "No official MCP yet.",
  },
];

/** Compare MCP URLs the way a user would: case-insensitive host, no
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

/** The user's existing server for a preset, so a second click reconnects
 *  the same row instead of adding a duplicate. */
export function installedFor(
  preset: FacilityPreset,
  servers: readonly McpServer[] | undefined,
): McpServer | undefined {
  if (preset.kind === "soon" || !servers) return undefined;
  return servers.find((s) => sameMcpUrl(s.url, preset.url));
}

export type PresetState =
  | "soon"
  | "available"
  | "needs_connect"
  | "needs_reauth"
  | "connected";

export function presetState(
  preset: FacilityPreset,
  server: McpServer | undefined,
): PresetState {
  if (preset.kind === "soon") return "soon";
  if (!server) return "available";
  if (server.needsReauth) return "needs_reauth";
  if (server.authMode === "oauth" && !server.oauthConnected) {
    return "needs_connect";
  }
  if (server.authMode === "headers" && !server.headers.some((h) => h.hasValue)) {
    return "needs_connect";
  }
  return "connected";
}
