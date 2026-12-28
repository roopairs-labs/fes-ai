import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import { encryptSecret } from "../convex/inference/crypto";
import { exchangeCode } from "../convex/inference/mcpOAuth";
import { resolveMcpServerConfigs, type StoredMcpServer } from "../convex/inference/mcpResolve";

/* A sign-in server that goes quiet. One token request gets 15 seconds, its
   answer included. After that the integration sits this use out, and its saved
   sign-in is left alone. The clock is fake, so nothing here really waits. */

const LIMIT = 15_000;
const TOKEN_URL = "https://auth.example.com/token";
const HEALTHY_URL = "https://auth.healthy.example.com/token";
const TOO_LONG = "The sign-in server took too long to answer. Try connecting again.";

const originalFetch = globalThis.fetch;
/** Encryption that hasn't finished. It takes real time, more on a busy machine. */
let encrypting = 0;
const spies = (["importKey", "encrypt", "decrypt"] as const).map((name) => {
  const real = crypto.subtle[name].bind(crypto.subtle) as (...args: unknown[]) => Promise<never>;
  return spyOn(crypto.subtle, name).mockImplementation((...args: unknown[]) => {
    encrypting += 1;
    return real(...args).finally(() => {
      encrypting -= 1;
    });
  });
});
let tracker: StoredMcpServer;
let healthy: StoredMcpServer;

beforeAll(async () => {
  // Fake, for the test keyring only.
  process.env.MCP_ENCRYPTION_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  const signedIn = async (id: string, name: string, tokenEndpoint: string) => ({
    id,
    name,
    url: "https://mcp.example.com/mcp",
    authMode: "oauth",
    headers: [],
    oauth: {
      clientId: "client-1",
      tokenEndpoint,
      refreshTokenCipher: await encryptSecret("refresh-1"),
      connected: true,
    },
  });
  tracker = await signedIn("server_1", "Tracker", TOKEN_URL);
  healthy = await signedIn("server_2", "Healthy", HEALTHY_URL);
});
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

type Reply = (signal: AbortSignal | null | undefined) => Response | Promise<Response>;

const aborted = () => new DOMException("The operation was aborted.", "AbortError");
const token = () => Response.json({ access_token: "access-2", refresh_token: "refresh-2" });
/** Accepts the request and never answers. */
const silent: Reply = (signal) =>
  new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(aborted())));
/** Sends half an answer, then nothing. */
const stalled: Reply = (signal) =>
  new Response(
    new ReadableStream({
      start(body) {
        body.enqueue(new TextEncoder().encode('{"access_token":'));
        signal?.addEventListener("abort", () => body.error(aborted()));
      },
    }),
  );
const slow = (ms: number): Reply => () =>
  new Promise((resolve) => setTimeout(() => resolve(token()), ms));

/** Answers token requests, and reports how many were sent. */
function signInServer(reply: Reply) {
  const sent: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(String(input));
    return String(input) === HEALTHY_URL ? token() : await reply(init?.signal);
  }) as typeof fetch;
  return sent;
}

/** One real turn of the event loop. The fake clock stops every timer that could
 *  wait for one. */
function turn() {
  const { port1, port2 } = new MessageChannel();
  return new Promise<void>((resolve) => {
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** Waits with the clock standing still. The limit starts with the request, and
 *  decrypting the saved sign-in before it takes longer on a busy machine. */
async function requestsSent(sent: string[], count = 1) {
  while (sent.length < count) await turn();
}

/** Runs a call to its end on the fake clock, and reports when and how it ended.
 *  The clock stands still while something is being encrypted, so a busy machine
 *  can't make a call look late. */
async function finish<T>(call: Promise<T>) {
  const started = Date.now();
  let end: { value?: T; error?: unknown; at: number } | undefined;
  call.then(
    (value) => (end = { value, at: Date.now() - started }),
    (error: unknown) => (end = { error, at: Date.now() - started }),
  );
  while (!end && Date.now() - started < LIMIT * 4) {
    do {
      for (let i = 0; i < 5; i += 1) await turn();
    } while (encrypting > 0);
    if (!end) jest.advanceTimersByTime(100);
  }
  if (!end) throw new Error("Still waiting after a minute.");
  return end;
}

function renew(servers: StoredMcpServer[], signal?: AbortSignal) {
  const saved: string[] = [];
  const expired: string[] = [];
  const call = resolveMcpServerConfigs(servers, {
    ...(signal ? { signal } : {}),
    persistRefreshedTokens: async ({ serverId }) => {
      saved.push(serverId);
    },
    onAuthExpired: async ({ serverId }) => {
      expired.push(serverId);
    },
  });
  return { call, saved, expired };
}

function expectAtLimit(at: number) {
  expect(at).toBeGreaterThanOrEqual(LIMIT);
  expect(at).toBeLessThanOrEqual(LIMIT + 500);
}

describe("renewing a sign-in", () => {
  for (const [how, reply] of [
    ["never answers", silent],
    ["stops halfway through its answer", stalled],
  ] as const) {
    test(`a server that ${how} is given up on, and the sign-in is kept`, async () => {
      const sent = signInServer(reply);
      const { call, saved, expired } = renew([tracker]);
      await requestsSent(sent);
      const end = await finish(call);
      expect(end.value).toEqual([]);
      expectAtLimit(end.at);
      expect(sent).toEqual([TOKEN_URL]);
      expect({ saved, expired }).toEqual({ saved: [], expired: [] });
    });
  }

  test("one silent server doesn't take the other integrations with it", async () => {
    const sent = signInServer(silent);
    const { call } = renew([tracker, healthy]);
    await requestsSent(sent, 2);
    const end = await finish(call);
    expect(end.value?.map((server) => server.name)).toEqual(["Healthy"]);
    expectAtLimit(end.at);
  });

  test("a slow answer inside the limit is still saved and used", async () => {
    signInServer(slow(LIMIT - 3_000));
    const { call, saved } = renew([tracker]);
    const end = await finish(call);
    expect(end.value?.[0]?.headers).toEqual([{ key: "Authorization", value: "Bearer access-2" }]);
    expect(saved).toEqual(["server_1"]);
  });

  /* The server may have replaced the refresh token before the fault. Sending
     the old one again can look like theft and end the sign-in for good. */
  test("a renewal is sent once, even when the fault looks temporary", async () => {
    const sent = signInServer(() => new Response("bad gateway", { status: 502 }));
    const { call, expired } = renew([tracker]);
    expect((await finish(call)).value).toEqual([]);
    expect(sent).toEqual([TOKEN_URL]);
    expect(expired).toEqual([]);
  });

  test("a stopped reply ends the wait at once and isn't taken for a slow server", async () => {
    const sent = signInServer(silent);
    const reply = new AbortController();
    const { call, expired } = renew([tracker], reply.signal);
    await requestsSent(sent);
    setTimeout(() => reply.abort(), 3_000);
    const end = await finish(call);
    expect(end.error).toMatchObject({ name: "AbortError" });
    expect(end.at).toBeLessThanOrEqual(3_500);
    expect(expired).toEqual([]);
  });

  test("a reply that was already stopped sends nothing", async () => {
    const sent = signInServer(token);
    const reply = new AbortController();
    reply.abort();
    const { call, saved, expired } = renew([tracker], reply.signal);
    expect((await finish(call)).error).toMatchObject({ name: "AbortError" });
    expect(sent).toEqual([]);
    expect({ saved, expired }).toEqual({ saved: [], expired: [] });
  });
});

describe("finishing a sign-in", () => {
  for (const [how, reply] of [
    ["never answers", silent],
    ["stops halfway through its answer", stalled],
  ] as const) {
    test(`a server that ${how} is given up on, with a reason the person can act on`, async () => {
      const sent = signInServer(reply);
      const end = await finish(
        exchangeCode({
          tokenEndpoint: TOKEN_URL,
          clientId: "client-1",
          code: "code-1",
          codeVerifier: "verifier-1",
          redirectUri: "https://app.example.com/callback",
        }),
      );
      expect(end.error).toMatchObject({ name: "TokenRequestUnknownError", message: TOO_LONG });
      expectAtLimit(end.at);
      expect(sent).toEqual([TOKEN_URL]);
    });
  }
});
