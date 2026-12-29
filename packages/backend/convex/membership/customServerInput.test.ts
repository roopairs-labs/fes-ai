/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { decryptSecret, encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* Settings > Integrations > Custom MCP servers: what can't work is refused as
   it's typed in, in words the form can show. Convex hides the text of any
   error that isn't a ConvexError in production. */

// Asked only when billing is on, which is off in every other test here.
vi.mock("autumn-js", () => ({
  Autumn: class {
    check = async () => ({ data: { allowed: false }, error: null });
  },
}));

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob" };
const MCP_URL = "https://mcp.example.com/mcp";
const URL_WITH_PASSWORD = "https://bob:secret@mcp.example.com/mcp";
const FULL_URL = "Enter a full https:// URL for the server.";
const NO_PASSWORD = "Take the username and password out of the URL. Use a header for them instead.";
const cantSend = (key: string) =>
  `The value for "${key}" has a character that can't be sent, such as "…" or a line break. Copy it again.`;
const notAName = (key: string) =>
  `"${key}" can't be a header name. Use letters, numbers and dashes.`;

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type Typed = { name?: string; url?: string; headers?: { key: string; value?: string }[] };

async function seat(t: T) {
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

/** Bob's server with one saved header, X-Key. */
async function addRow(t: T, fields: Partial<Doc<"mcpServers">> = {}): Promise<Id<"mcpServers">> {
  const valueCipher = await encryptSecret("saved");
  return await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: MCP_URL,
      enabled: true,
      authMode: "headers",
      headers: [{ key: "X-Key", valueCipher }],
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    }),
  );
}

const rows = (t: T) => t.run((ctx) => ctx.db.query("mcpServers").collect());
const headersOf = async (row: Doc<"mcpServers">) =>
  Object.fromEntries(
    await Promise.all(
      (row.headers ?? []).map(async (h) => [h.key, await decryptSecret(h.valueCipher)] as const),
    ),
  );

/** Answers the MCP handshake and tools/list, and keeps every request it saw. */
function fakeNetwork() {
  const sent: { url: string; headers: Headers }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: String(input), headers: new Headers(init?.headers) });
      const body = JSON.parse(String(init?.body ?? "{}")) as { method: string; id?: number };
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "initialize") return reply({});
      if (body.method === "tools/list") return reply({ tools: [{ name: "list_issues" }] });
      return new Response(null, { status: 202 });
    }),
  );
  return sent;
}

const asBob = (t: T) => t.withIdentity(BOB);
/** What the form gets to show: the ConvexError's sentence, never a plain error's. */
const sentence = (error: unknown) => (error instanceof ConvexError ? error.data : error);

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const header = (key: string, value?: string): Typed => ({ headers: [{ key, value }] });

const REFUSED: [string, Typed, string][] = [
  ["a URL without https://", { url: "mcp.example.com/mcp" }, FULL_URL],
  ["an http:// URL", { url: "http://mcp.example.com/mcp" }, FULL_URL],
  ["a URL with nothing after https://", { url: "https://" }, "That doesn't look like a valid URL."],
  ["a URL inside a network", { url: "https://localhost/mcp" }, "That host isn't allowed."],
  ["a URL that's too long", { url: `${MCP_URL}/${"a".repeat(2048)}` }, "That URL is too long."],
  ["a username and password in the URL", { url: URL_WITH_PASSWORD }, NO_PASSWORD],
  ["a key in place of the username", { url: "https://sk-1@mcp.example.com/mcp" }, NO_PASSWORD],
  ["a header value without a name", header(" ", "abc"), "Give each header a name."],
  ["a new header without a value", header("X-New"), 'Enter a value for "X-New".'],
  ["a new header with only spaces", header("X-New", "  "), 'Enter a value for "X-New".'],
  ["a header name with a colon", header("Authorization:", "Bearer abc"), notAName("Authorization:")],
  ["a header name with a space", header("X New", "abc"), notAName("X New")],
  ["a header name with an accent", header("X-Clé", "abc"), notAName("X-Clé")],
  ["a Host header", header("Host", "other.example"), "\"Host\" is set for you, so it can't be added here."],
  [
    "a Content-Length header in lower case",
    header("content-length", "3"),
    "\"content-length\" is set for you, so it can't be added here.",
  ],
  [
    "the same header twice",
    { headers: [{ key: "X-New", value: "1" }, { key: "x-new", value: "2" }] },
    '"x-new" is in the list twice. Keep one.',
  ],
  ["a masked key", header("X-New", "sk-ab…yz"), cantSend("X-New")],
  ["a line break inside a value", header("X-New", "ab\ncd"), cantSend("X-New")],
  ["a header name that's too long", header("X".repeat(121), "abc"), "A header name is too long."],
  ["a header value that's too long", header("X-New", "a".repeat(4097)), "A header value is too long."],
];

describe("what can't work is refused, with the reason", () => {
  test.each(REFUSED)("adding: %s", async (_label, typed, reason) => {
    const t = setup();
    await seat(t);
    const added = asBob(t).mutation(api.mcpServers.addServer, { name: "Tracker", url: MCP_URL, ...typed });
    expect(await added.catch(sentence)).toBe(reason);
    expect(await rows(t)).toEqual([]);
  });

  test.each(REFUSED)("editing: %s", async (_label, typed, reason) => {
    const t = setup();
    await seat(t);
    const id = await addRow(t);
    const before = await rows(t);
    const edited = asBob(t).mutation(api.mcpServers.updateServer, { id, name: "Renamed", url: MCP_URL, ...typed });
    expect(await edited.catch(sentence)).toBe(reason);
    expect(await rows(t)).toEqual(before);
  });

  test.each(REFUSED)("testing: %s", async (_label, typed, reason) => {
    const t = setup();
    await seat(t);
    const id = await addRow(t);
    const sent = fakeNetwork();
    const tested = asBob(t).action(api.mcpServers.testConnection, { id, url: MCP_URL, ...typed });
    expect(await tested.catch(sentence)).toBe(reason);
    expect(sent).toEqual([]);
  });

  test("a server without a name", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t);
    const nameless = { name: "  ", url: MCP_URL };
    const reason = "Give the server a name.";
    expect(await asBob(t).mutation(api.mcpServers.addServer, nameless).catch(sentence)).toBe(reason);
    expect(await asBob(t).mutation(api.mcpServers.updateServer, { id, ...nameless }).catch(sentence)).toBe(reason);
  });

  test("a saved header renamed with its value left blank, instead of losing it", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t);
    const before = await rows(t);
    const renamed = asBob(t).mutation(api.mcpServers.updateServer, { id, headers: [{ key: "X-Api-Key" }] });
    expect(await renamed.catch(sentence)).toBe('Enter a value for "X-Api-Key".');
    expect(await rows(t)).toEqual(before);
  });

  test("a server that was deleted", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t);
    await t.run((ctx) => ctx.db.delete(id));
    const { updateServer, setServerEnabled, removeServer, testConnection } = api.mcpServers;
    const answers = [
      asBob(t).mutation(updateServer, { id, name: "Renamed" }),
      asBob(t).mutation(setServerEnabled, { id, enabled: false }),
      asBob(t).mutation(removeServer, { id }),
      asBob(t).action(testConnection, { id, url: MCP_URL }),
    ].map((answer) => answer.catch(sentence));
    expect(new Set(await Promise.all(answers))).toEqual(new Set(["That server doesn't exist anymore."]));
  });

  test("a test on a plan without MCP servers", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
    vi.stubEnv("FES_GATE_CUSTOM_SERVERS", "on");
    const t = setup();
    await seat(t);
    const sent = fakeNetwork();
    const tested = asBob(t).action(api.mcpServers.testConnection, { url: MCP_URL });
    expect(await tested.catch(sentence)).toBe("Custom MCP servers are available on paid plans.");
    expect(sent).toEqual([]);
  });

  test("billing without the custom server gate still lets a free member test a connection", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
    const t = setup();
    await seat(t);
    fakeNetwork();
    expect(await asBob(t).action(api.mcpServers.testConnection, { url: MCP_URL }))
      .toMatchObject({ ok: true, toolCount: 1 });
  });

  test("a catalog URL variant follows the connected-app gate before a connection test", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
    vi.stubEnv("FES_GATE_CONNECTED_APPS", "on");
    const t = setup();
    await seat(t);
    const sent = fakeNetwork();
    const url = "https://MCP.maintainx.com/mcp/?region=test";
    const bob = asBob(t);
    expect(await bob.action(api.mcpServers.testConnection, { url }).catch(sentence))
      .toBe("Connected apps are available on paid plans.");
    expect(sent).toEqual([]);

    vi.stubEnv("FES_GATE_CONNECTED_APPS", "");
    vi.stubEnv("FES_GATE_CUSTOM_SERVERS", "on");
    expect(await bob.action(api.mcpServers.testConnection, { url })).toMatchObject({ ok: true, toolCount: 1 });
  });

  test("a Store install's reviewed address, not its saved pointer, decides the connection-test gate", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
    vi.stubEnv("FES_GATE_CUSTOM_SERVERS", "on");
    const t = setup();
    await seat(t);
    const integrationId = await t.run((ctx) => ctx.db.insert("integrations", {
      userId: "author", name: "Tracker", enabled: true, status: "approved",
      mcpUrl: MCP_URL, createdAt: 1, updatedAt: 1,
    }));
    const id = await addRow(t, { integrationId, headers: [] });
    const sent = fakeNetwork();
    const bob = asBob(t);
    const changed = "https://parts.example.com/mcp";
    expect(await bob.action(api.mcpServers.testConnection, { id, url: changed }).catch(sentence))
      .toBe("Custom MCP servers are available on paid plans.");
    expect(sent).toEqual([]);
    expect(await bob.action(api.mcpServers.testConnection, { id, url: `${MCP_URL}/?mode=test` }))
      .toMatchObject({ ok: true, toolCount: 1 });
    expect(await bob.query(api.mcpServers.listServers)).toMatchObject([{ id, capability: "connectedApps" }]);

    await bob.mutation(api.mcpServers.updateServer, { id, url: changed });
    expect(await bob.query(api.mcpServers.listServers)).toMatchObject([{ id, fromStore: true, capability: "customServers" }]);
    await bob.mutation(api.mcpServers.updateServer, { id, url: MCP_URL });
    await t.run((ctx) => ctx.db.delete(integrationId));
    expect(await bob.query(api.mcpServers.listServers)).toMatchObject([{ id, fromStore: true, capability: "customServers" }]);
  });
});

/* A chat asks for a server by its name, in any capitals. Of two with one name
   it uses the older, for as long as that one works. */
describe("a name that's taken is refused", () => {
  const TAKEN = "You already have a server called Tracker. Rename that one, or pick another name.";
  const SPELLINGS = [
    ["the same name", "Tracker"],
    ["the same name in other capitals", " tracKER "],
  ];

  test.each(SPELLINGS)("adding: %s", async (_label, name) => {
    const t = setup();
    await seat(t);
    await addRow(t, { enabled: false });
    const before = await rows(t);
    const added = asBob(t).mutation(api.mcpServers.addServer, { name, url: "https://other.example.com/mcp" });
    expect(await added.catch(sentence)).toBe(TAKEN);
    expect(await rows(t)).toEqual(before);
  });

  test.each(SPELLINGS)("renaming: %s", async (_label, name) => {
    const t = setup();
    await seat(t);
    await addRow(t);
    const id = await addRow(t, { name: "Orders" });
    const before = await rows(t);
    const renamed = asBob(t).mutation(api.mcpServers.updateServer, { id, name, url: MCP_URL });
    expect(await renamed.catch(sentence)).toBe(TAKEN);
    expect(await rows(t)).toEqual(before);
  });

  test("the name of an app from Integrations, which can't be edited here", async () => {
    const t = setup();
    await seat(t);
    await addRow(t, { name: "Gmail", composio: { toolkit: "gmail", status: "pending" } });
    const added = asBob(t).mutation(api.mcpServers.addServer, { name: "gmail", url: MCP_URL });
    expect(await added.catch(sentence)).toBe(
      "You already have an app called Gmail. Pick another name for this server.",
    );
  });

  test("but not a server's own name, in new capitals too", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t);
    for (const name of ["Tracker", "TRACKER"]) {
      await asBob(t).mutation(api.mcpServers.updateServer, { id, name, url: MCP_URL });
      expect((await rows(t))[0].name).toBe(name);
    }
  });

  test("nor a name somebody else's server has", async () => {
    const t = setup();
    await seat(t);
    await addRow(t, { userId: "amy" });
    await addRow(t, { userId: "amy", name: "Orders" });
    const id = await asBob(t).mutation(api.mcpServers.addServer, { name: "Tracker", url: MCP_URL });
    await asBob(t).mutation(api.mcpServers.updateServer, { id, name: "Orders" });
    expect((await rows(t)).at(-1)).toMatchObject({ userId: "bob", name: "Orders" });
  });

  test("two servers that already share a name can still be edited, paused and resumed", async () => {
    const t = setup();
    await seat(t);
    const ids = [await addRow(t), await addRow(t)];
    for (const [index, id] of ids.entries()) {
      const headers = [{ key: "X-Key", value: `new-${index}` }];
      await asBob(t).mutation(api.mcpServers.updateServer, { id, name: "Tracker", url: MCP_URL, headers });
      expect(await headersOf((await rows(t))[index])).toEqual({ "X-Key": `new-${index}` });
      for (const enabled of [false, true]) {
        await asBob(t).mutation(api.mcpServers.setServerEnabled, { id, enabled });
        expect((await rows(t))[index].enabled).toBe(enabled);
      }
    }
  });
});

describe("what works is still taken", () => {
  test("header names and values with every character that can be sent", async () => {
    const t = setup();
    await seat(t);
    const headers = [
      { key: "X_Key.v2~", value: "José\t{ok}" },
      { key: "!#$%&'*+-^`|", value: "abc" },
    ];
    await asBob(t).mutation(api.mcpServers.addServer, { name: "Tracker", url: MCP_URL, headers });
    const [row] = await rows(t);
    expect(await headersOf(row)).toEqual({ "X_Key.v2~": "José\t{ok}", "!#$%&'*+-^`|": "abc" });
  });

  test("a value pasted with spaces or a line break around it, without them", async () => {
    const t = setup();
    await seat(t);
    const headers = [{ key: " Authorization ", value: "  Bearer abc\n" }];
    await asBob(t).mutation(api.mcpServers.addServer, { name: "Tracker", url: MCP_URL, headers });
    const [row] = await rows(t);
    expect(await headersOf(row)).toEqual({ Authorization: "Bearer abc" });

    const sent = fakeNetwork();
    await asBob(t).action(api.mcpServers.testConnection, { url: MCP_URL, headers });
    expect(sent[0].headers.get("Authorization")).toBe("Bearer abc");
  });

  test("empty header rows, which count for nothing", async () => {
    const t = setup();
    await seat(t);
    const headers = [{ key: "" }, { key: " ", value: "" }];
    await asBob(t).mutation(api.mcpServers.addServer, { name: "Tracker", url: MCP_URL, headers });
    expect((await rows(t))[0].headers).toEqual([]);
    fakeNetwork();
    expect(await asBob(t).action(api.mcpServers.testConnection, { url: MCP_URL, headers })).toMatchObject({
      ok: true,
    });
  });

  test("a server saved earlier with a password in its URL can be renamed and tested", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, { url: URL_WITH_PASSWORD });
    const headers = [{ key: "X-Key" }];
    await asBob(t).mutation(api.mcpServers.updateServer, { id, name: "Renamed", url: URL_WITH_PASSWORD, headers });
    const [row] = await rows(t);
    expect(row).toMatchObject({ name: "Renamed", url: URL_WITH_PASSWORD });
    expect(await headersOf(row)).toEqual({ "X-Key": "saved" });

    const sent = fakeNetwork();
    expect(
      await asBob(t).action(api.mcpServers.testConnection, { id, url: URL_WITH_PASSWORD, headers }),
    ).toMatchObject({ ok: true });
    expect(sent[0].url).toBe(URL_WITH_PASSWORD);
  });
});
