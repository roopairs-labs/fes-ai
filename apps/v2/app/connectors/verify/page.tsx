import { VerifyConnector } from "./verify-connector";

/* Where the sign-in window ends up once a provider says yes: Composio's
   callback identity verifier for connectors, and our own callback for custom
   MCP servers (mcpOAuthFlow.mcpOAuthCallback). Nothing is connected until this
   signed-in page vouches for who came back. */
export default function VerifyConnectorPage() {
  return <VerifyConnector />;
}
