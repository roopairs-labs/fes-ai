import { afterEach, beforeAll, expect, test } from "bun:test";

import { encryptSecret } from "../convex/inference/crypto";
import { resolveMcpServerConfigs, type StoredMcpServer } from "../convex/inference/mcpResolve";
import { createAccessGate, gatedFetch, isAccessDenial } from "../convex/membership/accessGate";

/* An expired OAuth grant is refreshed with a POST to the provider's token
   endpoint. That POST goes out through the user's access gate and the turn's
   abort signal, so a removed member's grant is never refreshed, and a denial
   is not mistaken for an expired sign-in (the row is left alone). */

const TOKEN_URL = "https://auth.example.com/token";
const originalFetch = globalThis.fetch;
let row: StoredMcpServer;

beforeAll(async () => {
  // Fake, for the test keyring only.
  process.env.MCP_ENCRYPTION_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  row = {
    id: "server_1",
    name: "Tracker",
    url: "https://mcp.example.com/mcp",
    authMode: "oauth",
    headers: [],
    oauth: {
      clientId: "client-1",
      tokenEndpoint: TOKEN_URL,
      refreshTokenCipher: await encryptSecret("refresh-1"),
      connected: true,
    },
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function tokenServer() {
  const posts: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    posts.push(String(input));
    return Response.json({ access_token: "access-2", expires_in: 3600 });
  }) as typeof fetch;
  return posts;
}

test("a seated user's expired grant is refreshed through the gate", async () => {
  const posts = tokenServer();
  const gate = createAccessGate(async () => true);
  const configs = await resolveMcpServerConfigs([row], {
    fetch: gatedFetch(gate),
    persistRefreshedTokens: async () => {},
  });
  expect(posts).toEqual([TOKEN_URL]);
  expect(configs[0]?.headers).toEqual([{ key: "Authorization", value: "Bearer access-2" }]);
});

test("a removed member's grant is never refreshed, and the row isn't marked expired", async () => {
  const posts = tokenServer();
  const expired: string[] = [];
  const gate = createAccessGate(async () => false);
  let thrown: unknown;
  try {
    await resolveMcpServerConfigs([row], {
      fetch: gatedFetch(gate),
      persistRefreshedTokens: async () => {},
      onAuthExpired: async ({ serverId }) => {
        expired.push(serverId);
      },
    });
  } catch (error) {
    thrown = error;
  }
  expect(isAccessDenial(thrown)).toBe(true);
  expect(posts).toEqual([]);
  expect(expired).toEqual([]);
});

test("a stopped turn cancels the refresh and doesn't mark the row expired", async () => {
  const turn = new AbortController();
  turn.abort();
  const expired: string[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return Response.json({ access_token: "access-2" });
  }) as typeof fetch;
  await expect(
    resolveMcpServerConfigs([row], {
      signal: turn.signal,
      persistRefreshedTokens: async () => {},
      onAuthExpired: async ({ serverId }) => {
        expired.push(serverId);
      },
    }),
  ).rejects.toThrow();
  expect(expired).toEqual([]);
});
