import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import type { McpAuthMode, McpHeaderInput, TestConnectionResult } from "./mcp-servers";

/* Connecting an app that runs its own MCP server, from its card. Behind the
   card the connection is one of the person's MCP servers. */

type ServerId = Id<"mcpServers">;

type AddServer = (args: {
  name: string;
  url: string;
  authMode: McpAuthMode;
  headers?: McpHeaderInput[];
}) => Promise<ServerId>;

/** The vendor's sign-in page for a first connection. The server has to exist
 *  before its sign-in can start. When it can't start, the server goes away
 *  again and the card still says Connect. */
export async function firstSignInUrl(
  app: { name: string; url: string },
  deps: {
    addServer: AddServer;
    startOAuth: (args: { id: ServerId }) => Promise<{ authorizationUrl: string }>;
    removeServer: (args: { id: ServerId }) => Promise<unknown>;
  },
): Promise<string> {
  const id = await deps.addServer({ ...app, authMode: "oauth" });
  try {
    return (await deps.startOAuth({ id })).authorizationUrl;
  } catch (error) {
    // A server that couldn't be removed shows as an unfinished sign-in.
    await deps.removeServer({ id }).catch(() => {});
    throw error;
  }
}

/** Save pasted keys, but only after the vendor has accepted them, so a typo
 *  never replaces keys that work. Returns what went wrong, or null. */
export async function saveKeys(
  {
    name,
    url,
    serverId,
    headers,
  }: {
    name: string;
    url: string;
    /** The connection whose keys are being replaced, if there is one. */
    serverId?: ServerId;
    headers: { key: string; value: string }[];
  },
  deps: {
    testConnection: (args: {
      id?: ServerId;
      url: string;
      headers: McpHeaderInput[];
    }) => Promise<TestConnectionResult>;
    addServer: AddServer;
    updateServer: (args: { id: ServerId; headers: McpHeaderInput[] }) => Promise<unknown>;
  },
): Promise<string | null> {
  const check = await deps.testConnection({ url, headers });
  if (!check.ok) return check.error ?? "No answer.";
  let id = serverId;
  if (id) await deps.updateServer({ id, headers });
  else id = await deps.addServer({ name, url, authMode: "headers", headers });
  // Testing the saved connection records that it works, which also clears an
  // earlier "keys stopped working". The keys are in by now: calling a dropped
  // line a failure would have the person add the same app twice.
  await deps.testConnection({ id, url, headers }).catch(() => {});
  return null;
}
