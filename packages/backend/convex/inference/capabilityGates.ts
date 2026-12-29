import type { Doc } from "../_generated/dataModel";
import { INTEGRATIONS } from "../integrationRegistry/entries";

/* Which capabilities need a paid plan once billing is configured. Each has
   its own switch, off unless it says "on", so configuring billing takes
   nothing away by itself. Without billing nobody is asked for a plan.

   An open capability is not a free one: the free tier's forced model and
   daily caps, message and usage balances, provider limits, workspace access
   and the rest all still apply. */

export const CAPABILITY_GATE_ENV = {
  thinking: "FES_GATE_THINKING",
  search: "FES_GATE_SEARCH",
  images: "FES_GATE_IMAGES",
  largeModels: "FES_GATE_LARGE_MODELS",
  largeUploads: "FES_GATE_LARGE_UPLOADS",
  compaction: "FES_GATE_COMPACTION",
  connectedApps: "FES_GATE_CONNECTED_APPS",
  customServers: "FES_GATE_CUSTOM_SERVERS",
  skills: "FES_GATE_SKILLS",
  artifacts: "FES_GATE_ARTIFACTS",
  memory: "FES_GATE_MEMORY",
  lockedChats: "FES_GATE_LOCKED_CHATS",
} as const;

export type Capability = keyof typeof CAPABILITY_GATE_ENV;

/** True where the capability is for paid plans only. */
export type CapabilityGates = Record<Capability, boolean>;

type Env = Record<string, string | undefined>;

/** "on" asks for a paid plan, "off" or unset leaves it open. Anything else is
 *  a mistake: it stays open and the log names the variable. */
export function capabilityGateOn(capability: Capability, env: Env = process.env): boolean {
  const name = CAPABILITY_GATE_ENV[capability];
  const value = env[name]?.trim().toLowerCase();
  if (value === "on") return true;
  if (value && value !== "off") {
    console.warn("capability_gate_unknown_value", { name });
  }
  return false;
}

export function readCapabilityGates(env: Env = process.env): CapabilityGates {
  return Object.fromEntries(
    (Object.keys(CAPABILITY_GATE_ENV) as Capability[]).map((capability) => [
      capability, capabilityGateOn(capability, env),
    ]),
  ) as CapabilityGates;
}

export function serverCapability({
  url, integrationId, composio,
}: Pick<Doc<"mcpServers">, "url" | "integrationId" | "composio">): "connectedApps" | "customServers" {
  if (integrationId !== undefined || composio !== undefined) return "connectedApps";
  const known = INTEGRATIONS.some((app) =>
    app.status === "live" && app.connect.kind !== "composio" && app.connect.url === url,
  );
  return known ? "connectedApps" : "customServers";
}
