import type { Doc } from "../_generated/dataModel";
import type { ResolvedAgent } from "./spec";

/* What an agent approval is bound to, as stable fingerprints. An approval
   only covers the exact call on the exact server, as configured, asked for
   by the exact agent recipe; these hashes are how "exact" is checked. */

/** Lowercase hex SHA-256 of a string. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * The connection config revision of an integration row: where it points and
 * who it signs in as. Deliberately not `updatedAt`, which connection
 * bookkeeping (lastConnectedAt, lastError) bumps on every call, and not the
 * OAuth access token, which refreshes on its own. A changed URL, header,
 * OAuth client, reconnect (authRevision) or connector account all change it.
 */
export async function mcpServerRevision(
  row: Doc<"mcpServers">,
): Promise<string> {
  const composio = row.composio as
    | { toolkit?: string; connectedAccountId?: string; sessionId?: string }
    | undefined;
  return await sha256Hex(
    JSON.stringify({
      url: row.url,
      authMode: row.authMode ?? "headers",
      integrationId: row.integrationId ?? null,
      headers: (row.headers ?? []).map((h) => [h.key, h.valueCipher]),
      oauth: row.oauth
        ? {
            clientId: row.oauth.clientId,
            authorizationEndpoint: row.oauth.authorizationEndpoint,
            tokenEndpoint: row.oauth.tokenEndpoint,
            resource: row.oauth.resource ?? null,
            scope: row.oauth.scope ?? null,
          }
        : null,
      authRevision: row.authRevision ?? null,
      composio: composio
        ? {
            toolkit: composio.toolkit ?? null,
            connectedAccountId: composio.connectedAccountId ?? null,
            sessionId: composio.sessionId ?? null,
          }
        : null,
    }),
  );
}

/** The recipe revision of an agent: any edit to what it may do or how it
 *  behaves changes it. `updatedAt` is folded in for saved agents so even a
 *  same-content re-save counts as a change. */
export async function agentRevision(
  agent: ResolvedAgent,
  updatedAt?: number,
): Promise<string> {
  return await sha256Hex(
    JSON.stringify({
      key: agent.key,
      version: agent.version,
      instructions: agent.instructions,
      tools: agent.tools,
      skills: agent.skills,
      permissions: agent.permissions,
      updatedAt: updatedAt ?? null,
    }),
  );
}
