/* Facility software presets for Settings > Integrations: the work order and
   maintenance systems restaurants run on, prefilled so connecting one is a
   single click through the regular custom MCP server flow (the row is a
   normal `mcpServers` row; any credential goes through its encrypted path).
   The list, and the rule for which ones get a Connect button, is in
   packages/backend/convex/integrationRegistry/entries.ts. Evidence for each
   entry: docs/fes/facility-software-mcp.md. */

import { INTEGRATIONS } from "@whirl/backend/convex/integrationRegistry/entries";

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

/* Why each one isn't live yet, as this card words it. */
const SOON_REASONS: Record<string, string> = {
  ecotrak: "Waiting on Ecotrak to approve FES AI's sign-in address.",
  servicechannel: "No official MCP yet. We're planning our own connector.",
  square: "Waiting on Square to approve FES AI's sign-in address.",
  upkeep: "No official MCP yet.",
  toast: "No official MCP yet.",
};

/** Every registry entry that doesn't connect through Composio. */
export const FACILITY_PRESETS: readonly FacilityPreset[] = INTEGRATIONS.flatMap(
  (entry): FacilityPreset[] => {
    const { id, name, description, logo } = entry;
    const icon = logo.kind === "icon" ? logo.icon : "tool";
    const row = { id, name, description, icon };
    if (entry.status === "coming-soon") {
      return [{ ...row, kind: "soon", reason: SOON_REASONS[id] ?? "" }];
    }
    if (entry.connect.kind === "composio") return [];
    return [{ ...row, ...entry.connect, note: entry.note }];
  },
);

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
