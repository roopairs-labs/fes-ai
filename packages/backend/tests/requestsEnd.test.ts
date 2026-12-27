import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";

import { createFesClient } from "../convex/fes/client";
import { mcpCallTool, mcpListTools } from "../convex/inference/mcp";
import { discoverAuthServer, exchangeCode, registerClient } from "../convex/inference/mcpOAuth";

/* A request to someone else's server is over when the call that made it is:
   its signal is aborted, whether the answer was read, too long, or an error
   nobody read. And no signal is aborted twice, because in Convex's runtime a
   second abort() on one controller ends the whole action. */

const SERVER = "https://records.example.com/mcp";
const SIGN_IN = "https://login.example.com";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.useRealTimers();
});

const ok = (body: unknown) => () => Response.json(body);
/** 6 MiB, past every limit, and with no length up front. */
const tooLong = () => {
  let left = 24;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left === 0) return controller.close();
        left -= 1;
        controller.enqueue(new Uint8Array(256 * 1024).fill(0x20));
      },
    }),
  );
};
const broken = () => new Response("down", { status: 503 });

/** Answers by JSON-RPC method, or by URL, and keeps every request's signal. */
function serve(answers: Record<string, () => Response>) {
  const signals: (AbortSignal | null | undefined)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    signals.push(init?.signal);
    const text = String(init?.body ?? "");
    const method = text.startsWith("{") ? (JSON.parse(text) as { method?: string }).method : undefined;
    return (answers[method ?? String(input)] ?? (() => new Response("not found", { status: 404 })))();
  }) as typeof fetch;
  return signals;
}

const session = { initialize: ok({ jsonrpc: "2.0", id: 1, result: {} }), "notifications/initialized": () => new Response(null, { status: 202 }) };
const register = () => registerClient({ registrationEndpoint: `${SIGN_IN}/register`, redirectUri: "https://app.example.com/callback" });
const trade = () =>
  exchangeCode({
    tokenEndpoint: `${SIGN_IN}/token`,
    clientId: "client",
    code: "code",
    codeVerifier: "verifier",
    redirectUri: "https://app.example.com/callback",
  } as Parameters<typeof exchangeCode>[0]);
const discover = () => discoverAuthServer(SERVER);
const list = () => mcpListTools(SERVER, []);
const callTool = () => mcpCallTool(SERVER, [], "list_records", {});
const directory = () => createFesClient({ url: SERVER }).call("list_brands", {});

const CASES: [string, () => Promise<unknown>, Record<string, () => Response>][] = [
  ["a tool list", list, { ...session, "tools/list": ok({ jsonrpc: "2.0", id: 2, result: { tools: [] } }) }],
  ["a tool list that's too long", list, { ...session, "tools/list": tooLong }],
  ["a tool call", callTool, { ...session, "tools/call": ok({ jsonrpc: "2.0", id: 3, result: { content: [] } }) }],
  ["a tool call with a too long answer", callTool, { ...session, "tools/call": tooLong }],
  ["a tool call the server fails", callTool, { ...session, "tools/call": broken }],
  ["looking up a sign-in", discover, { [`https://records.example.com/.well-known/oauth-protected-resource/mcp`]: tooLong }],
  ["registering", register, { [`${SIGN_IN}/register`]: ok({ client_id: "client" }) }],
  ["registering with a too long answer", register, { [`${SIGN_IN}/register`]: tooLong }],
  ["a token request", trade, { [`${SIGN_IN}/token`]: ok({ access_token: "token", token_type: "Bearer" }) }],
  ["a token request the server fails", trade, { [`${SIGN_IN}/token`]: broken }],
  ["a directory lookup", directory, { ...session, "tools/call": ok({ jsonrpc: "2.0", id: 2, result: { structuredContent: { brands: [], hasMore: false } } }) }],
  ["a directory lookup with a too long answer", directory, { ...session, "tools/call": tooLong }],
];

describe("when the call is over, so are its requests", () => {
  test.each(CASES)("%s", async (_name, run, answers) => {
    const signals = serve(answers);
    const abort = spyOn(AbortController.prototype, "abort");
    try {
      await run().catch(() => undefined);
      expect(signals.length).toBeGreaterThan(0);
      expect(signals.every((signal) => signal?.aborted)).toBe(true);
      expect(abort.mock.contexts).toHaveLength(new Set(abort.mock.contexts).size);
    } finally {
      abort.mockRestore();
    }
  });
});

test("a stop just after the time limit doesn't abort a connected app's request again", async () => {
  jest.useFakeTimers();
  /* A request takes a moment to end once its signal is aborted. */
  let sent = () => {};
  const waiting = new Promise<void>((resolve) => (sent = resolve));
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => setTimeout(() => reject(init.signal?.reason), 5), { once: true });
      sent();
    })) as typeof fetch;
  const turn = new AbortController();
  const call = mcpCallTool(SERVER, [], "list_records", {}, { signal: turn.signal }).catch((error: unknown) => error);
  await waiting;
  const abort = spyOn(AbortController.prototype, "abort");
  try {
    jest.advanceTimersByTime(8_000);
    turn.abort();
    jest.advanceTimersByTime(5);
    await call;
    expect(abort).toHaveBeenCalledTimes(2); // The limit's, and the turn's own.
  } finally {
    abort.mockRestore();
  }
});
