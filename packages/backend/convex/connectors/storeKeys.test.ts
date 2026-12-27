/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { decryptSecret } from "../inference/crypto";
import { MAX_MCP_SERVERS_PER_USER, SERVER_LIMIT_MESSAGE } from "../mcpServers";
import schema from "../schema";

// An app in the store that takes a key has to accept it before the install is
// saved. `fetch` is that app: an MCP server that knows one key.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };
const ADDRESS = "https://mcp.parts.test/mcp";
const KEY = "parts-key-1";

const REFUSED = "Parts Lookup refused that key. Check it and paste it again.";
const UNREACHABLE = "Couldn't reach Parts Lookup, so nothing was saved. Try again in a moment.";
const NOT_CONNECTED =
  "Parts Lookup didn't connect, so nothing was saved. Check the key, or try again later.";

let asked: { url: string; method: string; headers: Headers }[];
/** An answer the app gives instead of its usual one. */
let instead:
  | ((method: string, signal: AbortSignal) => Response | undefined | Promise<Response | undefined>)
  | undefined;

async function partsLookup(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { id, method } = JSON.parse(String(init?.body)) as { id?: number; method: string };
  const headers = new Headers(init?.headers);
  asked.push({ url: String(input), method, headers });
  const answer = await instead?.(method, init!.signal!);
  if (answer) return answer;
  if (headers.get("X-Api-Key") !== KEY) return Response.json({ error: "No such key." }, { status: 401 });
  if (id === undefined) return new Response(null, { status: 202 });
  const result = method === "tools/list" ? { tools: [{ name: "find_part" }] } : {};
  return Response.json({ jsonrpc: "2.0", id, result });
}

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function addListing(t: T, fields: Partial<Doc<"integrations">> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("integrations", {
      userId: "dev",
      name: "Parts Lookup",
      mcpUrl: ADDRESS,
      authMode: "apiKey",
      authFields: [{ key: "X-Api-Key", label: "API key" }],
      enabled: true,
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    }),
  );
}
type Listing = Awaited<ReturnType<typeof addListing>>;

/** Presses Connect with these keys. Returns what the window says went wrong. */
async function connect(t: T, id: Listing, keys: Record<string, string> = { "X-Api-Key": KEY }) {
  const secrets = Object.entries(keys).map(([key, value]) => ({ key, value }));
  try {
    await t.withIdentity(alice).action(api.integrationStore.install, { id, secrets });
  } catch (error) {
    return error instanceof ConvexError ? (error.data as unknown) : "Server Error";
  }
  return null;
}

const installs = (t: T) => t.run((ctx) => ctx.db.query("mcpServers").collect());

beforeEach(() => {
  asked = [];
  instead = undefined;
  vi.stubGlobal("fetch", partsLookup);
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa("k".repeat(32)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("a key the app takes is saved, and the install counts as connected", async () => {
  const t = setup();
  const id = await addListing(t);

  expect(await connect(t, id, { "X-Api-Key": `  ${KEY}\n` })).toBeNull();

  expect(asked.map(({ method }) => method)).toContain("tools/list");
  for (const { url, headers } of asked) {
    expect([url, headers.get("X-Api-Key")]).toEqual([ADDRESS, KEY]);
  }
  const [row, ...others] = await installs(t);
  expect(others).toEqual([]);
  expect(row).toMatchObject({ integrationId: id, url: ADDRESS, lastConnectedAt: expect.any(Number) });
  const saved = row!.headers!;
  expect(saved.map(({ key }) => key)).toEqual(["X-Api-Key"]);
  expect(await decryptSecret(saved[0]!.valueCipher)).toBe(KEY);
});

describe("a key the app doesn't take", () => {
  test("is refused and not saved", async () => {
    const t = setup();
    expect(await connect(t, await addListing(t), { "X-Api-Key": "a-typo" })).toBe(REFUSED);
    expect(await installs(t)).toEqual([]);
  });

  test("is refused when the app only checks it for the tools", async () => {
    instead = (method) => (method === "tools/list" ? new Response(null, { status: 403 }) : undefined);
    const t = setup();
    expect(await connect(t, await addListing(t))).toBe(REFUSED);
    expect(await installs(t)).toEqual([]);
  });

  test("can be fixed in the same window", async () => {
    const t = setup();
    const id = await addListing(t);
    expect(await connect(t, id, { "X-Api-Key": "a-typo" })).toBe(REFUSED);
    expect(await connect(t, id)).toBeNull();
    expect(await installs(t)).toHaveLength(1);
  });

  test("two keys are sent together and refused together", async () => {
    const t = setup();
    const id = await addListing(t, {
      authFields: [
        { key: "X-Client-Id", label: "Client ID" },
        { key: "X-Api-Key", label: "Client secret" },
      ],
    });
    expect(await connect(t, id, { "X-Client-Id": "acme", "X-Api-Key": "a-typo" })).toBe(
      "Parts Lookup refused those keys. Check them and paste them again.",
    );
    expect(asked[0]!.headers.get("X-Client-Id")).toBe("acme");
    expect(await installs(t)).toEqual([]);
    expect(await connect(t, id, { "X-Client-Id": "acme", "X-Api-Key": KEY })).toBeNull();
    expect(await installs(t)).toHaveLength(1);
  });
});

describe("an app that can't say whether the key is right doesn't get the blame put on the key", () => {
  test.each<[string, NonNullable<typeof instead>]>([
    ["is offline", () => Promise.reject(new TypeError("fetch failed"))],
    ["is down", () => new Response("Bad gateway", { status: 502 })],
    ["is busy", () => new Response("Slow down", { status: 429 })],
  ])("when it %s", async (_, answer) => {
    instead = answer;
    const t = setup();
    expect(await connect(t, await addListing(t))).toBe(UNREACHABLE);
    expect(await installs(t)).toEqual([]);
  });

  test("when it never answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    instead = (_, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason as Error));
      });
    const t = setup();
    const said = connect(t, await addListing(t));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await said).toBe(UNREACHABLE);
    expect(await installs(t)).toEqual([]);
  });

  test.each<[string, NonNullable<typeof instead>]>([
    ["has moved", () => new Response("Not found", { status: 404 })],
    ["calls the request bad", () => Response.json({ message: "Keys start with parts-." }, { status: 400 })],
    [
      "answers with an error of its own",
      () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "No such account." } }),
    ],
    ["answers with a web page", () => new Response("<h1>Sign in</h1>", { headers: { "Content-Type": "text/html" } })],
  ])("when it %s", async (_, answer) => {
    instead = answer;
    const t = setup();
    expect(await connect(t, await addListing(t))).toBe(NOT_CONNECTED);
    expect(await installs(t)).toEqual([]);
  });
});

describe("no key leaves for an install that can't be saved", () => {
  test("the listing was switched off", async () => {
    const t = setup();
    expect(await connect(t, await addListing(t, { enabled: false }))).toBe(
      "That integration isn't available right now.",
    );
    expect(asked).toEqual([]);
  });

  test("it is installed already", async () => {
    const t = setup();
    const id = await addListing(t);
    await connect(t, id);
    asked = [];
    expect(await connect(t, id)).toBe("You already have this integration installed.");
    expect(asked).toEqual([]);
  });

  test("the person has as many servers as fit", async () => {
    const t = setup();
    const id = await addListing(t);
    await t.run(async (ctx) => {
      for (let n = 0; n < MAX_MCP_SERVERS_PER_USER; n += 1) {
        await ctx.db.insert("mcpServers", {
          userId: alice.subject,
          name: `Server ${n}`,
          url: `https://mcp-${n}.example.com/mcp`,
          enabled: true,
          headers: [],
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });
    expect(await connect(t, id)).toBe(SERVER_LIMIT_MESSAGE);
    expect(asked).toEqual([]);
  });

  test("a field is empty", async () => {
    const t = setup();
    expect(await connect(t, await addListing(t), { "X-Api-Key": " " })).toBe('Fill in "API key" first.');
    expect(asked).toEqual([]);
  });

  test.each(["parts-key…", "parts-\nkey"])("%j can't be sent as a key", async (value) => {
    const t = setup();
    expect(await connect(t, await addListing(t), { "X-Api-Key": value })).toBe(
      '"API key" has a character that can\'t be sent, such as "…" or a line break. Copy it again.',
    );
    expect(asked).toEqual([]);
    expect(await installs(t)).toEqual([]);
  });
});

test("a key is only saved for the address that took it", async () => {
  const t = setup();
  const id = await addListing(t);
  instead = async (method) => {
    if (method === "tools/list") {
      await t.run((ctx) => ctx.db.patch(id, { mcpUrl: "https://new.parts.test/mcp" }));
    }
    return undefined;
  };
  expect(await connect(t, id)).toBe("Parts Lookup was just changed. Try again.");
  expect(await installs(t)).toEqual([]);
});

test.each([
  ["none", "headers"],
  ["oauth", "oauth"],
] as const)("an app with auth mode %s takes no key, so it isn't asked", async (authMode, saved) => {
  instead = () => new Response(null, { status: 503 });
  const t = setup();
  expect(await connect(t, await addListing(t, { authMode }), {})).toBeNull();
  expect(asked).toEqual([]);
  const [row] = await installs(t);
  expect(row).toMatchObject({ authMode: saved, headers: [] });
  expect(row!.lastConnectedAt).toBeUndefined();
});
