import type { Doc } from "../_generated/dataModel";
import { isComposioReady } from "../connectors/state";

export function isRecordConnection(server: Doc<"mcpServers">): boolean {
  return server.enabled &&
    server.authExpiredAt === undefined &&
    isComposioReady(server) &&
    (server.authMode !== "oauth" || (
      server.oauth?.connected === true &&
      Boolean(server.oauth.accessTokenCipher || server.oauth.refreshTokenCipher)
    ));
}
