import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { StoreIntegration } from "./integrations-data";

/** Whether adding this listing runs through someone else's sign-in window. */
export function needsSignInFlow(
  listing: Pick<StoreIntegration, "authMode" | "composioConnect">,
): boolean {
  return listing.authMode === "oauth" || listing.composioConnect;
}

/**
 * The install behind a listing: a new one, or the one an earlier try left
 * unfinished. `install` also connects apps that need no sign-in, so when
 * only that part failed, the saved install still has to be connected here.
 * A sign-in is picked up again by the caller, in the popup.
 */
export async function ensureInstalled(
  listing: StoreIntegration,
  actions: {
    install: (args: { id: Id<"integrations"> }) => Promise<{ serverId: Id<"mcpServers"> }>;
    reconnect: (args: { serverId: Id<"mcpServers"> }) => Promise<unknown>;
  },
): Promise<Id<"mcpServers">> {
  const serverId = listing.installedServerId;
  if (!serverId) return (await actions.install({ id: listing.id })).serverId;
  if (!needsSignInFlow(listing)) await actions.reconnect({ serverId });
  return serverId;
}
