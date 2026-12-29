import { INTEGRATIONS } from "./entries";

function mcpAddress(raw: string): string {
  try {
    const url = new URL(raw.trim());
    return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return raw.trim().replace(/\/+$/, "");
  }
}

/** Catalog identity, not a comparison for authorization or request URLs. */
export function sameMcpUrl(a: string, b: string): boolean {
  return mcpAddress(a) === mcpAddress(b);
}

export type ServerCapability = "connectedApps" | "customServers";

const catalogAddresses = INTEGRATIONS.flatMap((app) =>
  app.status === "live" && app.connect.kind !== "composio"
    ? [mcpAddress(app.connect.url)]
    : [],
);

export function serverCapability({
  url, fromComposio, storeUrl,
}: {
  url: string;
  fromComposio?: boolean;
  storeUrl?: string;
}): ServerCapability {
  if (fromComposio || (storeUrl && sameMcpUrl(url, storeUrl)) || catalogAddresses.includes(mcpAddress(url))) {
    return "connectedApps";
  }
  return "customServers";
}
