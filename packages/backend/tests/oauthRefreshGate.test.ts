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

test("the refresh POST never follows a redirect, and a redirect doesn't mark the row expired", async () => {
  const seen: { url: string; redirect?: RequestRedirect }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), redirect: init?.redirect });
    if (init?.redirect !== "manual") {
      // A fetch that follows would land here, on another host, with the body.
      return Response.json({ access_token: "followed" });
    }
    return new Response(null, { status: 307, headers: { Location: "https://evil.example.com/token" } });
  }) as typeof fetch;
  const expired: string[] = [];
  const configs = await resolveMcpServerConfigs([row], {
    persistRefreshedTokens: async () => {},
    onAuthExpired: async ({ serverId }) => {
      expired.push(serverId);
    },
  });
  expect(seen).toEqual([{ url: TOKEN_URL, redirect: "manual" }]);
  expect(configs).toEqual([]);
  expect(expired).toEqual([]);
});

test("a refresh lost in flight is unknown: the server sits this one out, the row isn't marked expired", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("network connection was lost");
  }) as unknown as typeof fetch;
  const expired: string[] = [];
  const configs = await resolveMcpServerConfigs([row], {
    persistRefreshedTokens: async () => {},
    onAuthExpired: async ({ serverId }) => {
      expired.push(serverId);
    },
  });
  expect(configs).toEqual([]);
  expect(expired).toEqual([]);
});

test("a turn stopped while the refresh is in flight doesn't mark the row expired", async () => {
  const turn = new AbortController();
  const expired: string[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    turn.abort();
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

test("a token endpoint that answers with a rejection still marks the grant expired", async () => {
  globalThis.fetch = (async () =>
    Response.json({ error: "invalid_grant" }, { status: 400 })) as unknown as typeof fetch;
  const expired: string[] = [];
  await resolveMcpServerConfigs([row], {
    persistRefreshedTokens: async () => {},
    onAuthExpired: async ({ serverId }) => {
      expired.push(serverId);
    },
  });
  expect(expired).toEqual(["server_1"]);
});

/* Only an OAuth error answer proves a grant is dead. A provider outage, a
   rate limit or an unreadable answer sits the server out for this use and
   leaves the row alone, so the user is not asked to reconnect for nothing. */

async function refreshWith(reply: () => Response) {
  globalThis.fetch = (async () => reply()) as unknown as typeof fetch;
  const expired: { serverId: string; expectedRefreshTokenCipher?: string }[] = [];
  const configs = await resolveMcpServerConfigs([row], {
    persistRefreshedTokens: async () => {},
    onAuthExpired: async ({ serverId, expectedRefreshTokenCipher }) => {
      expired.push({ serverId, expectedRefreshTokenCipher });
    },
  });
  return { configs, expired };
}

for (const status of [500, 502, 503, 504]) {
  test(`a refresh answered HTTP ${status} sits out and does not mark the grant expired`, async () => {
    const { configs, expired } = await refreshWith(
      () => new Response("<html>Bad gateway</html>", { status }),
    );
    expect(configs).toEqual([]);
    expect(expired).toEqual([]);
  });
}

test("a 5xx that carries an OAuth-looking error still does not mark the grant expired", async () => {
  const { expired } = await refreshWith(() =>
    Response.json({ error: "server_error" }, { status: 503 }),
  );
  expect(expired).toEqual([]);
});

test("a 429 with an error field is about the request, not the grant", async () => {
  const { expired } = await refreshWith(() =>
    Response.json({ error: "slow_down" }, { status: 429 }),
  );
  expect(expired).toEqual([]);
});

test("a 2xx that isn't JSON, or has no access_token, does not mark the grant expired", async () => {
  for (const reply of [
    () => new Response("not json", { status: 200 }),
    () => Response.json({ token_type: "bearer" }),
  ]) {
    const { configs, expired } = await refreshWith(reply);
    expect(configs).toEqual([]);
    expect(expired).toEqual([]);
  }
});

test("a 4xx with no OAuth error field does not mark the grant expired", async () => {
  const { expired } = await refreshWith(() => new Response("Not Found", { status: 404 }));
  expect(expired).toEqual([]);
});

test("an OAuth error answer marks the grant expired, naming the grant that was rejected", async () => {
  for (const reply of [
    () => Response.json({ error: "invalid_client" }, { status: 401 }),
    // Some providers answer an OAuth error with 200.
    () => Response.json({ error: "bad_refresh_token" }, { status: 200 }),
  ]) {
    const { expired } = await refreshWith(reply);
    expect(expired).toEqual([
      { serverId: "server_1", expectedRefreshTokenCipher: row.oauth!.refreshTokenCipher },
    ]);
  }
});

/* The refreshed grant is saved with compare-and-set. The save names the
   grant it refreshed; when the row moved on (or the seat ended) the save is
   "stale", and the new token is never used. */

test("the save names the stored grant and generation it refreshed", async () => {
  tokenServer();
  const saves: { expectedRefreshTokenCipher: string; expectedServerRevision?: string }[] = [];
  await resolveMcpServerConfigs([{ ...row, revision: "rev-1" }], {
    persistRefreshedTokens: async ({ expectedRefreshTokenCipher, expectedServerRevision }) => {
      saves.push({ expectedRefreshTokenCipher, expectedServerRevision });
      return "updated";
    },
  });
  expect(saves).toEqual([
    { expectedRefreshTokenCipher: row.oauth!.refreshTokenCipher!, expectedServerRevision: "rev-1" },
  ]);
});

test("a stale save sits the server out, never uses the token and never marks it expired", async () => {
  tokenServer();
  const expired: string[] = [];
  const configs = await resolveMcpServerConfigs([row], {
    persistRefreshedTokens: async () => "stale",
    onAuthExpired: async ({ serverId }) => {
      expired.push(serverId);
    },
  });
  expect(configs).toEqual([]);
  expect(expired).toEqual([]);
});
