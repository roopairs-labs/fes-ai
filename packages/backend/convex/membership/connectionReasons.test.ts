/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import {
  createMcpGatewayTools,
  MAX_MCP_BODY_BYTES,
  MCP_CALL_TOOL_NAME,
  MCP_LIST_TOOLS_NAME,
} from "../inference/mcp";
import schema from "../schema";

/* What a person is told when a custom MCP server can't be used: under Test
   connection, and on the server's row afterwards. The servers are fakes. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob" };
const HOME = "https://mcp.example.com/mcp";
const TOKENS = "https://auth.example.com/token";

const NOT_MCP =
  "There's no MCP server at this URL. Look for the right one in the service's docs.";
const UNREACHABLE = "Couldn't reach the server. Check its URL, or try again in a moment.";
const TOO_SLOW = "The server took too long to answer. Try again in a moment.";
const TROUBLE = "The server had a problem. Try again in a moment.";
const NEEDS_KEY =
  "This server needs a key or a sign-in. Add your key as a header, or add the server with OAuth.";
const KEY_REFUSED = "The server refused your key. Enter it again, or use a new one.";
const SIGN_IN_REFUSED = "The server refused this sign-in. Connect it again.";
const SIGN_IN_EXPIRED = "The sign-in to this server expired. Connect it again.";

type Answer = (init: RequestInit) => Response | Promise<Response>;
type Method = "initialize" | "notifications/initialized" | "tools/list" | "tools/call";
type Server = Partial<Record<Method | "all" | "token", Answer>>;

const page = (status: number): Answer => () =>
  new Response("<h1>Hello</h1>", { status, headers: { "content-type": "text/html" } });
const json = (body: unknown, status = 200): Answer => () => Response.json(body, { status });
const goTo = (location: string): Answer => () =>
  new Response(null, { status: 307, headers: { location } });
const offline: Answer = () => Promise.reject(new TypeError("error sending request for url"));
/** Rejects once the request is given up on, like fetch does. */
const silent: Answer = (init) =>
  new Promise<never>((_, reject) =>
    init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
  );
const cutOff: Answer = () =>
  new Response(
    new ReadableStream({ start: (body) => body.error(new TypeError("connection reset")) }),
  );
const rpc = (answer: Record<string, unknown>, status = 200): Answer => (init) => {
  const { id } = JSON.parse(String(init.body)) as { id?: number };
  return Response.json({ jsonrpc: "2.0", id, ...answer }, { status });
};
const rpcError = (code: number, message: string, status = 200) =>
  rpc({ error: { code, message } }, status);
/** What a tool answers when it couldn't do its work. */
const unhappy = (text: string) => rpc({ result: { isError: true, content: [{ type: "text", text }] } });
const listing = (...names: string[]) => rpc({ result: { tools: names.map((name) => ({ name })) } });

/** A handshake that works once, and answers like this from then on. */
function once(answer: Answer): Answer {
  let used = false;
  return (init) => {
    if (used) return answer(init);
    used = true;
    return rpc({ result: {} })(init);
  };
}

/** One server at HOME. It works, apart from what `changed` says. Like Convex's
 *  own fetch, this one only gives up on a signal that is set while it waits. */
function serve(changed: Server) {
  const sent: { method: string; headers: Headers }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (String(input) === TOKENS) return await changed.token!(init);
    const { method } = JSON.parse(String(init.body)) as { method: Method };
    sent.push({ method, headers: new Headers(init.headers) });
    const answer = changed.all ?? changed[method];
    if (answer) return await answer(init);
    if (method === "initialize") return await rpc({ result: {} })(init);
    if (method === "tools/list") return await listing("find_assets")(init);
    return new Response(null, { status: 202 });
  });
  return sent;
}

/** Bob has a seat. */
async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: 1,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    });
  });
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;
type Row = Partial<Doc<"mcpServers">>;

/** Bob has a server with a key, which worked the last time. */
async function addServer(t: T, row: Row = {}) {
  const valueCipher = await encryptSecret("old-key");
  return await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: HOME,
      enabled: true,
      authMode: "headers",
      headers: [{ key: "X-Key", valueCipher }],
      lastConnectedAt: 5,
      createdAt: 1,
      updatedAt: 1,
      ...row,
    }),
  );
}
/** An app in the store. */
const addListing = (t: T) =>
  t.run((ctx) =>
    ctx.db.insert("integrations", {
      userId: "admin",
      name: "Tracker",
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
const signedIn = async (): Promise<Row> => ({
  authMode: "oauth",
  headers: [],
  oauth: {
    clientId: "client-1",
    authorizationEndpoint: "https://auth.example.com/authorize",
    tokenEndpoint: TOKENS,
    refreshTokenCipher: await encryptSecret("refresh-1"),
    connected: true,
  },
});

type Header = { key: string; value?: string };
const SAVED_KEY: Header[] = [{ key: "X-Key" }];
const testServer = (t: T, args: { id?: Id<"mcpServers">; url?: string; headers?: Header[] }) =>
  t.withIdentity(BOB).action(api.mcpServers.testConnection, { url: HOME, headers: [], ...args });
/** What the list shows for Bob's server. */
async function shown(t: T) {
  const [{ lastConnectedAt, lastError, needsReauth }] = await t
    .withIdentity(BOB)
    .query(api.mcpServers.listServers, {});
  return { lastConnectedAt, lastError, needsReauth };
}
const WORKED = { lastConnectedAt: 5, lastError: undefined, needsReauth: false };
const UNTESTED = { lastConnectedAt: undefined, lastError: undefined, needsReauth: false };

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("CONVEX_SITE_URL", "https://deploy.example.com");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Test connection says why", () => {
  test.each<[string, Server, string]>([
    ["the URL is a web page", { all: page(200) }, NOT_MCP],
    ["the URL answers with other JSON", { all: json({ hello: "world" }) }, NOT_MCP],
    ["the URL answers with nothing", { all: () => new Response(null, { status: 204 }) }, NOT_MCP],
    ["the list isn't one", { "tools/list": rpc({ result: { tools: "none" } }) }, NOT_MCP],
    ["there is nothing at the URL", { all: page(404) }, NOT_MCP],
    ["the URL only takes a GET", { all: page(405) }, NOT_MCP],
    ["the URL is gone", { all: page(410) }, NOT_MCP],
    ["the server is offline", { all: offline }, UNREACHABLE],
    ["the connection drops halfway", { "tools/list": cutOff }, UNREACHABLE],
    ["the server gives up waiting", { all: page(408) }, TOO_SLOW],
    ["the server is too busy", { all: page(429) }, "The server is too busy. Try again in a moment."],
    ["the server fails", { all: page(500) }, TROUBLE],
    ["the server is down", { "tools/list": page(503) }, TROUBLE],
    ["it needs a key", { all: page(401) }, NEEDS_KEY],
    ["it needs permission", { all: page(403) }, NEEDS_KEY],
    [
      "it only speaks a newer version",
      { all: rpcError(-32022, "Unsupported protocol version", 400) },
      "FES AI can't use this server yet. It needs a newer version of MCP.",
    ],
    [
      "it sends us to another site",
      { all: goTo("https://login.example.org/start?next=1") },
      "The server's address leads to a different site, login.example.org, so FES AI stopped there. Check the server URL.",
    ],
    [
      "it keeps redirecting",
      { all: goTo(HOME) },
      "The server's address keeps redirecting. Check the server URL.",
    ],
    [
      "it says no, with a reason",
      { "tools/list": rpcError(-32000, "Ask your admin to turn this on.") },
      "The server turned FES AI down: Ask your admin to turn this on.",
    ],
    [
      "it says no, with a very long reason",
      { all: rpcError(-32000, "a".repeat(5000)) },
      `The server turned FES AI down: ${"a".repeat(200)}`,
    ],
    ["it says no with a web page", { all: page(400) }, "The server turned FES AI down (HTTP 400)."],
    [
      "it says no without a word",
      { "tools/list": rpc({ error: { code: -32000 } }) },
      "The server turned FES AI down.",
    ],
    [
      "its answer is too large",
      {
        "tools/list": () =>
          new Response("{}", { headers: { "content-length": String(MAX_MCP_BODY_BYTES + 1) } }),
      },
      "The integration's answer was larger than 4 MiB, so it was not read.",
    ],
  ])("when %s", async (_label, server, message) => {
    serve(server);
    expect(await testServer(await setup(), {})).toEqual({
      ok: false,
      toolCount: 0,
      tools: [],
      error: message,
    });
  });

  test.each<[string, Server]>([
    ["never answers", { all: silent }],
    ["goes quiet after its first answer", { "notifications/initialized": silent }],
    ["goes quiet when asked for its tools", { "tools/list": silent }],
  ])("when the server %s", async (_label, server) => {
    const t = await setup();
    serve(server);
    vi.useFakeTimers();
    const told = testServer(t, {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await told).error).toBe(TOO_SLOW);
  });

  test("when a key that was typed is refused", async () => {
    const sent = serve({ all: page(401) });
    const told = await testServer(await setup(), { headers: [{ key: "X-Key", value: "wrong" }] });
    expect(told.error).toBe(KEY_REFUSED);
    expect(sent[0].headers.get("x-key")).toBe("wrong");
  });
});

describe("Test connection works", () => {
  test.each<[string, Server, string[]]>([
    ["with a server that has tools", { "tools/list": listing("a", "b") }, ["a", "b"]],
    ["with a server that has no tools yet", { "tools/list": listing() }, []],
    ["with a server that never has tools", { "tools/list": rpcError(-32601, "Method not found") }, []],
    ["when only the handshake is off", { initialize: page(200) }, ["find_assets"]],
    [
      "when only the next page isn't a list",
      {
        "tools/list": (init) =>
          String(init.body).includes("cursor")
            ? page(200)(init)
            : rpc({ result: { tools: [{ name: "a" }], nextCursor: "2" } })(init),
      },
      ["a"],
    ],
  ])("%s", async (_label, server, names) => {
    serve(server);
    expect(await testServer(await setup(), {})).toEqual({
      ok: true,
      toolCount: names.length,
      tools: names.map((name) => ({ name })),
    });
  });
});

describe("a server's row", () => {
  test("keeps why its key was refused, until the key works again", async () => {
    const t = await setup();
    const id = await addServer(t);
    serve({ all: page(401) });
    expect((await testServer(t, { id, headers: SAVED_KEY })).error).toBe(KEY_REFUSED);
    expect(await shown(t)).toEqual({ ...WORKED, lastError: KEY_REFUSED, needsReauth: true });

    const sent = serve({});
    expect((await testServer(t, { id, headers: SAVED_KEY })).ok).toBe(true);
    expect(sent[0].headers.get("x-key")).toBe("old-key");
    expect(await shown(t)).toEqual({ ...WORKED, lastConnectedAt: expect.any(Number) });
  });

  test("doesn't ask for a new key when the server only had a problem", async () => {
    const t = await setup();
    const id = await addServer(t);
    serve({ all: page(500) });
    await testServer(t, { id, headers: SAVED_KEY });
    expect(await shown(t)).toEqual({ ...WORKED, lastError: TROUBLE });
  });

  test.each<[string, { url?: string; headers: Header[] }, Row?]>([
    ["a new key", { headers: [{ key: "X-Key", value: "new-key" }] }],
    ["one more header", { headers: [...SAVED_KEY, { key: "X-Team", value: "west" }] }],
    ["a header taken out", { headers: [] }],
    ["another address", { url: `${HOME}/v2`, headers: [] }, { headers: [] }],
    [
      "a key, when the saved one can't be read back",
      { headers: [{ key: "X-Key", value: "old-key" }] },
      { headers: [{ key: "X-Key", valueCipher: "unreadable" }] },
    ],
  ])("doesn't change over a test of what isn't saved: %s", async (_label, typed, saved) => {
    const t = await setup();
    const id = await addServer(t, saved);
    serve({ all: page(401) });
    expect((await testServer(t, { id, ...typed })).ok).toBe(false);
    serve({});
    expect((await testServer(t, { id, ...typed })).ok).toBe(true);
    expect(await shown(t)).toEqual(WORKED);
  });

  const update = (t: T, args: { id: Id<"mcpServers">; name?: string; url?: string; headers?: Header[] }) =>
    t.withIdentity(BOB).mutation(api.mcpServers.updateServer, args);
  const BROKEN: Row = { lastError: KEY_REFUSED, authExpiredAt: 7 };

  test.each<[string, { url?: string; headers: Header[] }]>([
    ["a new key", { headers: [{ key: "X-Key", value: "new-key" }] }],
    ["the same key, entered again", { headers: [{ key: "X-Key", value: "old-key" }] }],
    ["a header taken out", { headers: [] }],
    ["a new address", { url: `${HOME}/v2`, headers: [{ key: "X-Key", value: "new-key" }] }],
  ])("starts over once %s is saved", async (_label, change) => {
    const t = await setup();
    const id = await addServer(t, BROKEN);
    await update(t, { id, name: "Tracker", url: HOME, ...change });
    expect(await shown(t)).toEqual(UNTESTED);
  });

  test.each<[string, Answer]>([
    ["works", listing("find_assets")],
    ["is refused", page(401)],
  ])("drops a test that ends after a new key is saved: the old one %s", async (_label, answer) => {
    const t = await setup();
    const id = await addServer(t);
    serve({
      "tools/list": async (init) => {
        await update(t, { id, headers: [{ key: "X-Key", value: "new-key" }] });
        return await answer(init);
      },
    });
    await testServer(t, { id, headers: SAVED_KEY });
    expect(await shown(t)).toEqual(UNTESTED);
  });

  /* What the Integrations page does with pasted keys: it saves them, then tests
     the saved server with the keys still typed in. */
  const PASTED: Header[] = [
    { key: "X-Id", value: "new-id" },
    { key: "X-Key", value: "new-key" },
  ];
  test.each<[string, (t: T) => Promise<Id<"mcpServers">>]>([
    [
      "for a new server",
      (t) =>
        t.withIdentity(BOB).mutation(api.mcpServers.addServer, {
          name: "Tracker",
          url: HOME,
          authMode: "headers",
          headers: PASTED,
        }),
    ],
    [
      "in place of one that stopped working",
      async (t) => {
        const id = await addServer(t, BROKEN);
        await update(t, { id, headers: PASTED });
        return id;
      },
    ],
  ])("keeps a test with the key that was just saved: %s", async (_label, save) => {
    const t = await setup();
    const id = await save(t);
    expect(await shown(t)).toEqual(UNTESTED);

    const sent = serve({});
    expect((await testServer(t, { id, headers: PASTED })).ok).toBe(true);
    expect(sent[0].headers.get("x-key")).toBe("new-key");
    const works = { ...WORKED, lastConnectedAt: expect.any(Number) };
    expect(await shown(t)).toEqual(works);

    serve({ all: page(401) });
    await testServer(t, { id, headers: [PASTED[0], { key: "X-Key", value: "newer-key" }] });
    expect(await shown(t)).toEqual(works);
    await testServer(t, { id, headers: PASTED });
    expect(await shown(t)).toEqual({ ...works, lastError: KEY_REFUSED, needsReauth: true });
  });

  test("drops a Connect that fails after the address changed", async () => {
    const t = await setup();
    const id = await addServer(t, { authMode: "oauth", headers: [] });
    vi.stubGlobal("fetch", async () => {
      await update(t, { id, url: `${HOME}/v2` });
      throw new TypeError("error sending request for url");
    });
    await expect(
      t.withIdentity(BOB).action(api.mcpOAuthFlow.startOAuth, { id }),
    ).rejects.toThrow();
    expect(await shown(t)).toEqual(UNTESTED);
  });

  test("stays as it was after a rename", async () => {
    const t = await setup();
    const id = await addServer(t, BROKEN);
    await update(t, { id, name: "Work orders", url: HOME, headers: SAVED_KEY });
    await update(t, { id, name: "Work orders" });
    expect(await shown(t)).toEqual({ ...WORKED, lastError: KEY_REFUSED, needsReauth: true });
  });

  test("starts over when a signed-in server moves", async () => {
    const t = await setup();
    const id = await addServer(t, { ...(await signedIn()), ...BROKEN });
    await update(t, { id, name: "Tracker", url: HOME, headers: [] });
    expect((await shown(t)).needsReauth).toBe(true);
    await update(t, { id, name: "Tracker", url: `${HOME}/v2`, headers: [] });
    expect(await shown(t)).toEqual(UNTESTED);
  });

  test("says nothing more once its owner has no seat", async () => {
    const t = await setup();
    const id = await addServer(t);
    await t.run(async (ctx) => {
      const seat = await ctx.db.query("memberships").first();
      await ctx.db.patch(seat!._id, { status: "removed" });
    });
    const before = await t.run((ctx) => ctx.db.get(id));
    await t.mutation(internal.mcpServers.recordConnectionResult, { id, ok: false, error: "No.", at: 9 });
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
  });
});

describe("a server with a sign-in", () => {
  const signIn = json({ access_token: "access-2", expires_in: 3600 });

  test("asks to connect again when the server refuses the sign-in", async () => {
    const t = await setup();
    const id = await addServer(t, await signedIn());
    const sent = serve({ token: signIn, all: page(401) });
    expect((await testServer(t, { id })).error).toBe(SIGN_IN_REFUSED);
    expect(sent[0].headers.get("authorization")).toBe("Bearer access-2");
    expect((await shown(t)).needsReauth).toBe(true);
  });

  test("asks to connect again when the sign-in can't be renewed", async () => {
    const t = await setup();
    const id = await addServer(t, await signedIn());
    const sent = serve({ token: json({ error: "invalid_grant" }, 400) });
    expect((await testServer(t, { id })).error).toBe(SIGN_IN_EXPIRED);
    expect(await shown(t)).toEqual({ ...WORKED, lastError: SIGN_IN_EXPIRED, needsReauth: true });
    expect(sent).toEqual([]);
  });

  test("stays signed in when renewing it only failed on the way", async () => {
    const t = await setup();
    const id = await addServer(t, await signedIn());
    serve({ token: page(502) });
    expect((await testServer(t, { id })).error).toBe("Couldn't reach the sign-in server. Try again.");
    expect(await shown(t)).toEqual(WORKED);
  });

  test("stays signed in when AI is turned off in the app, and says so", async () => {
    vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify([{ mcpUrl: HOME, aiOff: { codes: ["AI_DISABLED"], field: "kind" } }]));
    const t = await setup();
    const id = await addServer(t, await signedIn());
    const sent = serve({ token: json({ error: "access_denied", kind: "AI_DISABLED" }, 503) });
    expect((await testServer(t, { id })).error).toMatch(/^AI is turned off in .+\. Ask an admin there to turn it on\.$/);
    expect(await shown(t)).toEqual(WORKED);
    expect(sent).toEqual([]);
  });

  test.each<[string, Answer, string, string?]>([
    ["can't be reached", offline, "Couldn't reach mcp.example.com. Try again in a moment."],
    [
      "has no sign-in",
      page(404),
      "This connection can't be set up right now. Ask your workspace admin for help.",
      "[mcp] Connect failed at mcp.example.com: This server doesn't offer OAuth.",
    ],
  ])("from the store gives no advice about a URL when it %s", async (_label, answer, message, logged) => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = await setup();
    const id = await addServer(t, { ...(await signedIn()), integrationId: await addListing(t) });
    vi.stubGlobal("fetch", answer);
    await expect(
      t.withIdentity(BOB).action(api.mcpOAuthFlow.startOAuth, { id }),
    ).rejects.toMatchObject({ data: message });
    expect((await shown(t)).lastError).toBe(message);
    // Whoever runs the store finds the real reason in the log.
    expect(log.mock.calls.flat()).toEqual(logged ? [expect.stringContaining(logged)] : []);
  });

  test("keeps why Connect failed, until a sign-in starts", async () => {
    const t = await setup();
    const id = await addServer(t, { authMode: "oauth", headers: [], lastConnectedAt: undefined });
    const connect = () => t.withIdentity(BOB).action(api.mcpOAuthFlow.startOAuth, { id });
    vi.stubGlobal("fetch", offline);
    await expect(connect()).rejects.toThrow();
    const reason =
      "Couldn't reach mcp.example.com. Check the server URL, or try again in a moment.";
    expect(await shown(t)).toEqual({ ...UNTESTED, lastError: reason });

    const auth = "https://mcp.example.com";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      String(input) === `${auth}/register`
        ? Response.json({ client_id: "client-1" }, { status: 201 })
        : String(input) === `${auth}/.well-known/oauth-authorization-server`
          ? Response.json({
              issuer: auth,
              authorization_endpoint: `${auth}/authorize`,
              token_endpoint: `${auth}/token`,
              registration_endpoint: `${auth}/register`,
            })
          : new Response(null, { status: 404 }),
    );
    await connect();
    expect(await shown(t)).toEqual(UNTESTED);
  });
});

/** What one reply uses for Bob's server. It saves the outcomes like a chat. */
const gateway = (t: T, id: Id<"mcpServers">, signal?: AbortSignal) =>
  createMcpGatewayTools({
    signal,
    resolveServers: async () => [{ id, name: "Tracker", url: HOME, headers: [] }],
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async () => {},
    onServerResult: async ({ id: _id, revision: expectedServerRevision, ...result }) => {
      await t.mutation(internal.mcpServers.recordConnectionResult, {
        id,
        at: 9,
        expectedServerRevision,
        ...result,
      });
    },
  });

/** One reply that lists the tools, or runs these. Gives back what the model
 *  read last. */
async function chat(t: T, id: Id<"mcpServers">, ...calls: string[]) {
  const { tools } = gateway(t, id);
  let answer = "";
  for (const tool of calls.length > 0 ? calls : [undefined]) {
    const { execute } = tools[tool ? MCP_CALL_TOOL_NAME : MCP_LIST_TOOLS_NAME];
    answer = await (execute as (input: unknown) => Promise<string>)({ integration: "Tracker", tool });
  }
  return answer;
}

describe("a chat that can't use a server", () => {
  test.each<[string, Server, Row, string, boolean]>([
    ["is offline", { all: offline }, {}, UNREACHABLE, false],
    ["isn't an MCP server", { all: page(200) }, {}, NOT_MCP, false],
    ["refuses the key", { all: page(401) }, {}, KEY_REFUSED, true],
    ["wants a key it never got", { all: page(401) }, { headers: [] }, NEEDS_KEY, true],
    ["refuses the sign-in", { all: page(401) }, { authMode: "oauth", headers: [] }, SIGN_IN_REFUSED, true],
    [
      "won't list its tools",
      { "tools/list": rpcError(-32000, "Ask your admin to turn this on.") },
      {},
      "The server turned FES AI down: Ask your admin to turn this on.",
      false,
    ],
  ])("leaves a sentence on the row when it %s", async (_label, server, row, message, needsReauth) => {
    const t = await setup();
    const id = await addServer(t, row);
    serve(server);
    // The model still gets the details.
    expect(await chat(t, id)).toContain('"retry":{"safe":false');
    expect(await shown(t)).toEqual({ ...WORKED, lastError: message, needsReauth });
    expect((await t.run((ctx) => ctx.db.get(id)))?.lastError).toBe(message);
  });

  test.each<[string, Answer]>([
    ["its input", rpcError(-32602, "Invalid params: q is required")],
    ["the request", json({ message: "No such asset" }, 404)],
    ["what it finds", unhappy("None")],
    ["the service behind it", unhappy('{"status":503,"message":"Try again later"}')],
  ])("leaves the row alone when a tool doesn't like %s", async (_label, answer) => {
    const t = await setup();
    const id = await addServer(t);
    serve({ "tools/call": answer });
    expect(await chat(t, id, "find_assets")).toContain('"ok":false');
    expect(await shown(t)).toEqual(WORKED);
  });

  test.each<[string, Server, string, boolean]>([
    ["refuses the key", { "tools/call": page(401) }, KEY_REFUSED, true],
    ["refuses the key in its answer", { "tools/call": unhappy('{"status":401}') }, KEY_REFUSED, true],
    ["has a problem", { "tools/call": page(502) }, TROUBLE, false],
    ["is offline", { "tools/call": offline }, UNREACHABLE, false],
    ["goes quiet", { "tools/call": silent }, TOO_SLOW, false],
    ["lets nobody in anymore", { initialize: once(page(400)) }, "The server turned FES AI down (HTTP 400).", false],
  ])("marks the row when the server %s after its tools were listed", async (_label, server, message, needsReauth) => {
    const t = await setup();
    const id = await addServer(t);
    serve(server);
    vi.useFakeTimers();
    const done = chat(t, id, "find_assets");
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(await shown(t)).toEqual({ ...WORKED, lastError: message, needsReauth });
  });

  test("doesn't send people to a URL they can't change, for an app from the store", async () => {
    const t = await setup();
    const id = await addServer(t, { integrationId: await addListing(t), headers: [] });
    for (const [server, message] of [
      [{ all: offline }, "Couldn't reach the server. Try again in a moment."],
      [{ all: page(404) }, "There's no MCP server at this app's address right now. Try again later."],
      [{ all: page(401) }, SIGN_IN_REFUSED],
    ] as [Server, string][]) {
      serve(server);
      await chat(t, id);
      expect((await shown(t)).lastError).toBe(message);
    }
  });
});

/* Later in a chat the model already knows the tools, so it runs one without
   listing them first. The tool is still looked up on the server before it runs. */
describe("a chat that goes straight to a tool", () => {
  const FOUND = rpc({ result: { content: [{ type: "text", text: "Boiler 4" }] } });
  const NOW_CONNECTED = { lastConnectedAt: 9, lastError: undefined, needsReauth: false };

  const busy: Answer = () => new Response(null, { status: 429, headers: { "retry-after": "30" } });

  test.each<[string, Answer, string, boolean, RegExp]>([
    ["is offline", offline, UNREACHABLE, false, /Retry once the integration is reachable/],
    ["is too busy", busy, "The server is too busy. Try again in a moment.", false, /"afterSeconds":30/],
    ["goes quiet", silent, TOO_SLOW, false, /Retry once the integration is reachable/],
    ["refuses the key", page(401), KEY_REFUSED, true, /Reconnect the integration/],
  ])("marks the row and tells the model when the server %s", async (_label, answer, message, needsReauth, advice) => {
    const t = await setup();
    const id = await addServer(t);
    const sent = serve({ all: answer });
    vi.useFakeTimers();
    const done = chat(t, id, "find_assets");
    await vi.advanceTimersByTimeAsync(10_000);
    const read = await done;
    expect(await shown(t)).toEqual({ ...WORKED, lastError: message, needsReauth });
    expect(sent.map(({ method }) => method)).toEqual(["initialize"]);
    expect(read).toMatch(/^Couldn't read the list of tools from Tracker, so the call was not made:/);
    expect(read).toMatch(advice);
    expect(read).toContain("no provider action was sent");
    expect(read).toContain(`"safe":${!needsReauth}`);
  });

  test("clears an old problem once a tool answers", async () => {
    const t = await setup();
    const id = await addServer(t, { lastError: KEY_REFUSED, authExpiredAt: 3 });
    serve({ "tools/call": FOUND });
    await chat(t, id, "find_assets");
    expect(await shown(t)).toEqual(NOW_CONNECTED);
  });

  /** Gives these answers, one after the other. */
  const inTurn = (...answers: Answer[]): Answer => (init) => answers.shift()!(init);

  test.each<[string, Server]>([
    ["its list of tools", { "tools/list": inTurn(page(502), listing("find_assets")), "tools/call": FOUND }],
    ["a tool that worked before", { "tools/call": inTurn(FOUND, page(502), FOUND) }],
  ])("clears its own problem with %s when the next try works", async (_label, server) => {
    const t = await setup();
    const id = await addServer(t);
    serve(server);
    await chat(t, id, "find_assets", "find_assets", "find_assets");
    expect(await shown(t)).toEqual(NOW_CONNECTED);
  });

  test("blames nobody when the chat is stopped", async () => {
    const t = await setup();
    const id = await addServer(t);
    const stop = new AbortController();
    serve({
      "tools/list": (init) => {
        const waiting = silent(init);
        stop.abort();
        return waiting;
      },
    });
    const { execute } = gateway(t, id, stop.signal).tools[MCP_CALL_TOOL_NAME];
    await (execute as (input: unknown) => Promise<string>)({ integration: "Tracker", tool: "find_assets" });
    expect(await shown(t)).toEqual(WORKED);
  });

  test("saves only once that the server works", async () => {
    const t = await setup();
    const id = await addServer(t);
    serve({ "tools/call": FOUND });
    const save = vi.spyOn(t, "mutation");
    await chat(t, id, "find_assets", "find_assets", "find_assets");
    expect(save).toHaveBeenCalledTimes(1);
  });
});

test.each<[string, Server, Row]>([
  ["works", {}, { lastConnectedAt: 9 }],
  ["can't be used", { all: page(401) }, { lastError: KEY_REFUSED }],
])("a server tagged in a message is marked when it %s", async (_label, server, change) => {
  const t = await setup();
  const id = await addServer(t);
  serve(server);
  await gateway(t, id).preloadTools("Tracker");
  expect(await shown(t)).toMatchObject(change);
});
