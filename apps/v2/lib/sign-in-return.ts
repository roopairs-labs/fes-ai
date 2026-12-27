/* What a sign-in brought back to /connectors/verify. Composio puts its session
   in the query. Our own callbacks put their values after the `#` (finishInApp
   in packages/backend/convex/mcpOAuthFlow.ts, and connectors/http.ts for apps
   that take a pasted key), the part of an address a browser keeps to itself. */

export type SignInReturn =
  | { flow: "composio"; sessionUri: string }
  | { flow: "connector"; server: string; attempt: string }
  | { flow: "server" | "scan"; state: string; code: string; iss: string[] };

/** The sign-in to finish, or null when the address doesn't carry a whole one. */
export function readSignInReturn({
  search,
  hash,
}: Pick<Location, "search" | "hash">): SignInReturn | null {
  const sessionUri = new URLSearchParams(search).get("session_uri");
  if (sessionUri) return { flow: "composio", sessionUri };

  const values = new URLSearchParams(hash.slice(1));
  const flow = values.get("flow");
  if (flow === "connector") {
    const server = values.get("server");
    const attempt = values.get("attempt");
    return server && attempt ? { flow, server, attempt } : null;
  }
  const state = values.get("state");
  const code = values.get("code");
  if ((flow !== "server" && flow !== "scan") || !state || !code) return null;
  return { flow, state, code, iss: values.getAll("iss") };
}
