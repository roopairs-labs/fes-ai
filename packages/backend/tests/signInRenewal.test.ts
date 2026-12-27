import { afterEach, beforeAll, expect, test } from "bun:test";

import { encryptSecret } from "../convex/inference/crypto";
import { resolveMcpServerConfigs } from "../convex/inference/mcpResolve";

/* A sign-in is renewed about once an hour, without the person. It has to keep
   what they allowed on the service's page, which can be more or less than
   Connect asked for. The sign-in server here is a fake. */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  // Fake, for the test keyring only.
  process.env.MCP_ENCRYPTION_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Renews like RFC 6749, section 6: a renewal that names permissions gets just
 *  those, one that names none keeps what the person allowed, and one they never
 *  allowed is turned down. The new token spells out what it is good for. */
function signInServer(allowed: string[]) {
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const named = new URLSearchParams(String(init?.body)).get("scope")?.split(" ") ?? allowed;
    return named.every((permission) => allowed.includes(permission))
      ? Response.json({ access_token: named.join("+"), expires_in: 3600 })
      : Response.json({ error: "invalid_scope" }, { status: 400 });
  }) as typeof fetch;
}

/** Uses a server whose access token has run out. */
async function renew(askedFor: string) {
  const expired: string[] = [];
  const [server] = await resolveMcpServerConfigs(
    [
      {
        id: "server_1",
        name: "Tracker",
        url: "https://mcp.example.com/mcp",
        authMode: "oauth",
        headers: [],
        oauth: {
          clientId: "client-1",
          tokenEndpoint: "https://auth.example.com/token",
          scope: askedFor,
          refreshTokenCipher: await encryptSecret("refresh-1"),
          connected: true,
        },
      },
    ],
    {
      persistRefreshedTokens: async () => {},
      onAuthExpired: async ({ reason }) => void expired.push(reason),
    },
  );
  return { sent: server?.headers[0]?.value, expired };
}

for (const [label, askedFor, allowed] of [
  ["more than", "read", ["read", "write"]],
  ["less than", "read write", ["read"]],
  ["exactly", "read write", ["read", "write"]],
] as const) {
  test(`someone who allowed ${label} Connect asked for keeps just that`, async () => {
    signInServer([...allowed]);
    expect(await renew(askedFor)).toEqual({ sent: `Bearer ${allowed.join("+")}`, expired: [] });
  });
}
