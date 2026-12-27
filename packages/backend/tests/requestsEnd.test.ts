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

/** An MCP server that opens a session and gives `answer` to one method. */
const mcp = (method: string, answer: () => Response) => ({
  initialize: ok({ jsonrpc: "2.0", id: 1, result: {} }),
  "notifications/initialized": () => new Response(null, { status: 202 }),
  [method]: answer,
});
const noTools = ok({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
const noContent = ok({ jsonrpc: "2.0", id: 3, result: { content: [] } });
const noBrands = ok({ jsonrpc: "2.0", id: 2, result: { structuredContent: { brands: [], hasMore: false } } });
const METADATA = "https://records.example.com/.well-known/oauth-protected-resource/mcp";
const REGISTER = `${SIGN_IN}/register`;
const TOKEN = `${SIGN_IN}/token`;
const redirectUri = "https://app.example.com/callback";

const list = () => mcpListTools(SERVER, []);
const callTool = () => mcpCallTool(SERVER, [], "list_records", {});
const discover = () => discoverAuthServer(SERVER);
const register = () => registerClient({ registrationEndpoint: REGISTER, redirectUri });
const trade = () =>
  exchangeCode({ tokenEndpoint: TOKEN, clientId: "client", code: "code", codeVerifier: "verifier", redirectUri });
const directory = () => createFesClient({ url: SERVER }).call("list_brands", {});

const CASES: [string, () => Promise<unknown>, Record<string, () => Response>][] = [
  ["a tool list", list, mcp("tools/list", noTools)],
  ["a tool list that's too long", list, mcp("tools/list", tooLong)],
  ["a tool call", callTool, mcp("tools/call", noContent)],
  ["a tool call with a too long answer", callTool, mcp("tools/call", tooLong)],
  ["a tool call the server fails", callTool, mcp("tools/call", broken)],
  ["looking up a sign-in", discover, { [METADATA]: tooLong }],
  ["registering", register, { [REGISTER]: ok({ client_id: "client" }) }],
  ["registering with a too long answer", register, { [REGISTER]: tooLong }],
  ["a token request", trade, { [TOKEN]: ok({ access_token: "token", token_type: "Bearer" }) }],
  ["a token request the server fails", trade, { [TOKEN]: broken }],
  ["a directory lookup", directory, mcp("tools/call", noBrands)],
  ["a directory lookup with a too long answer", directory, mcp("tools/call", tooLong)],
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

/** A server that never answers. A request takes a moment to end once its signal is aborted. */
function silence(): Promise<void> {
  let sent = () => {};
  const waiting = new Promise<void>((resolve) => (sent = resolve));
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => setTimeout(() => reject(init.signal?.reason), 5), { once: true });
      sent();
    })) as typeof fetch;
  return waiting;
}

/** Runs `call` to its 8 s time limit and counts the aborts from then on. */
async function pastTheLimit(call: () => Promise<unknown>, atTheLimit = () => {}): Promise<number> {
  jest.useFakeTimers();
  const waiting = silence();
  const ended = call().catch(() => undefined);
  await waiting;
  const abort = spyOn(AbortController.prototype, "abort");
  try {
    jest.advanceTimersByTime(8_000);
    atTheLimit();
    jest.advanceTimersByTime(5);
    await ended;
    return abort.mock.calls.length;
  } finally {
    abort.mockRestore();
  }
}

describe("a request that reached its time limit isn't aborted again", () => {
  test.each([
    ["looking up a sign-in", discover],
    ["registering", register],
  ])("when %s is over", async (_name, call) => {
    expect(await pastTheLimit(call)).toBe(1);
  });

  test("when the reply is stopped just after it", async () => {
    const turn = new AbortController();
    const call = () => mcpCallTool(SERVER, [], "list_records", {}, { signal: turn.signal });
    expect(await pastTheLimit(call, () => turn.abort())).toBe(2); // The limit's, and the turn's own.
  });
});
