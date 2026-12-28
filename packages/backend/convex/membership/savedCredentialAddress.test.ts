/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { decryptSecret, encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* Settings > MCP servers: a saved header value or sign-in belongs to the
   address it was saved for. A test or an edit at another address asks for the
   header value again, or for a new sign-in. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const SITE = "https://deploy.example.com";
const MCP_URL = "https://mcp.example.com/mcp";
const NEW_URL = "https://new.example.net/mcp";
const TOKEN_URL = "https://auth.example.com/token";
const RETYPE_KEY = 'Enter the value for "X-Key" again. A saved value only goes to the address it was saved for.';
const RECONNECT = "Save the new address, then connect again. A sign-in only works at the address it was made for.";

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type ServerFields = Partial<Omit<Doc<"mcpServers">, "_id" | "_creationTime">>;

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

async function addRow(t: T, fields: ServerFields): Promise<Id<"mcpServers">> {
  return await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: MCP_URL,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    }),
  );
}

const withKeys = async (...keys: string[]): Promise<ServerFields> => ({
  authMode: "headers",
  headers: await Promise.all(
    keys.map(async (key) => ({ key, valueCipher: await encryptSecret(`saved ${key}`) })),
  ),
});

const signedIn = async (grant: { expiresAt?: number } = {}): Promise<ServerFields> => ({
  authMode: "oauth",
  headers: [],
  oauth: {
    clientId: "client-1",
    authorizationEndpoint: "https://auth.example.com/authorize",
    tokenEndpoint: TOKEN_URL,
    accessTokenCipher: await encryptSecret("saved token"),
    refreshTokenCipher: await encryptSecret("saved refresh"),
    connected: true,
    ...grant,
  },
});

const read = async (t: T, id: Id<"mcpServers">) => (await t.run((ctx) => ctx.db.get(id)))!;
const plainHeaders = async (row: Doc<"mcpServers">) =>
  Object.fromEntries(
    await Promise.all(
      (row.headers ?? []).map(async (h) => [h.key, await decryptSecret(h.valueCipher)] as const),
    ),
  );

/** Answers the MCP handshake, tools/list and token refreshes, and keeps every
 *  request it saw. */
function fakeNetwork() {
  const sent: { url: string; headers: Headers }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      sent.push({ url, headers: new Headers(init?.headers) });
      if (url === TOKEN_URL) return Response.json({ access_token: "refreshed", expires_in: 3600 });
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
const dataOf = (error: unknown) => (error instanceof ConvexError ? error.data : error);

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("SITE_URL", "https://app.example.com");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("testing a saved server", () => {
  test("at its own address, the saved values are used", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await withKeys("X-Key", "X-Team"));
    const sent = fakeNetwork();
    const result = await asBob(t).action(api.mcpServers.testConnection, {
      id,
      url: ` ${MCP_URL} `,
      headers: [{ key: "X-Key" }, { key: "X-Team", value: "typed" }],
    });
    expect(result).toMatchObject({ ok: true, toolCount: 1 });
    expect(sent[0].headers.get("X-Key")).toBe("saved X-Key");
    expect(sent[0].headers.get("X-Team")).toBe("typed");
  });

  test.each([
    ["another host", NEW_URL],
    ["a subdomain", "https://eu.mcp.example.com/mcp"],
    ["another port", "https://mcp.example.com:8443/mcp"],
    ["another path", "https://mcp.example.com/other"],
    ["another query", `${MCP_URL}?team=2`],
  ])("at %s, a saved header value has to be typed again", async (_label, url) => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await withKeys("X-Key"));
    const sent = fakeNetwork();
    const result = await asBob(t).action(api.mcpServers.testConnection, {
      id,
      url,
      headers: [{ key: "X-Key" }],
    });
    expect(result).toMatchObject({ ok: false, error: RETYPE_KEY });
    expect(sent).toEqual([]);
  });

  test("at a new address, one value left blank stops the test even when another is typed", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await withKeys("X-Team", "X-Key"));
    const sent = fakeNetwork();
    const result = await asBob(t).action(api.mcpServers.testConnection, {
      id,
      url: NEW_URL,
      headers: [{ key: "X-Team", value: "typed" }, { key: "X-Key", value: "" }],
    });
    expect(result).toMatchObject({ ok: false, error: RETYPE_KEY });
    expect(sent).toEqual([]);
  });

  test("at a new address with every value typed, the test runs on what was typed", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await withKeys("X-Key"));
    const sent = fakeNetwork();
    const result = await asBob(t).action(api.mcpServers.testConnection, {
      id,
      url: NEW_URL,
      headers: [{ key: "X-Key", value: "typed" }],
    });
    expect(result).toMatchObject({ ok: true, toolCount: 1 });
    expect(new Set(sent.map((r) => r.url))).toEqual(new Set([NEW_URL]));
    expect(sent[0].headers.get("X-Key")).toBe("typed");
  });

  test.each([
    ["live", undefined],
    ["expired", 1],
  ])("at a new address, a %s sign-in has to be made again", async (_label, expiresAt) => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await signedIn({ expiresAt }));
    const sent = fakeNetwork();
    const result = await asBob(t).action(api.mcpServers.testConnection, { id, url: NEW_URL });
    expect(result).toMatchObject({ ok: false, error: RECONNECT });
    expect(sent).toEqual([]);
  });
});

describe("testing a connector", () => {
  test("is refused here, at its own address too, and sends nothing", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, { composio: { toolkit: "gmail", status: "connected" } });
    const sent = fakeNetwork();
    const result = await asBob(t).action(api.mcpServers.testConnection, { id, url: MCP_URL });
    expect(result).toMatchObject({
      ok: false,
      error: "This app manages its own address and sign-in. Reconnect it from Integrations instead.",
    });
    expect(sent).toEqual([]);
  });
});

describe("saving a new address", () => {
  test.each([
    ["left blank", { headers: [{ key: "X-Key" }] }],
    ["sent as an empty string", { headers: [{ key: "X-Key", value: "" }] }],
    ["not mentioned", {}],
  ])("asks for a saved header value %s, and changes nothing", async (_label, edit) => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await withKeys("X-Key"));
    const before = await read(t, id);
    const error = await asBob(t)
      .mutation(api.mcpServers.updateServer, { id, name: "Renamed", url: NEW_URL, ...edit })
      .catch(dataOf);
    expect(error).toBe(RETYPE_KEY);
    expect(await read(t, id)).toEqual(before);
  });

  test("keeps only the values typed for it", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await withKeys("X-Key", "X-Team"));
    await asBob(t).mutation(api.mcpServers.updateServer, {
      id,
      url: NEW_URL,
      headers: [{ key: "X-Key", value: "typed" }],
    });
    const row = await read(t, id);
    expect(row.url).toBe(NEW_URL);
    expect(await plainHeaders(row)).toEqual({ "X-Key": "typed" });
  });

  test("needs nothing typed when the server has no saved values", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, { authMode: "headers", headers: [] });
    await asBob(t).mutation(api.mcpServers.updateServer, { id, url: NEW_URL });
    expect((await read(t, id)).url).toBe(NEW_URL);
  });

  test("a rename or a header edit at the same address keeps the saved values", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await withKeys("X-Key", "X-Team"));
    await asBob(t).mutation(api.mcpServers.updateServer, { id, name: "Renamed" });
    await asBob(t).mutation(api.mcpServers.updateServer, {
      id,
      url: MCP_URL,
      headers: [{ key: "X-Key" }, { key: "X-Team", value: "typed" }],
    });
    const row = await read(t, id);
    expect(row.name).toBe("Renamed");
    expect(await plainHeaders(row)).toEqual({ "X-Key": "saved X-Key", "X-Team": "typed" });
  });
});

describe("a sign-in under way while the address changes", () => {
  test("one already open closes, so finishing it stores nothing", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await signedIn());
    await t.run((ctx) =>
      ctx.db.insert("mcpOAuthFlows", {
        userId: "bob",
        serverId: id,
        state: "state-1",
        codeVerifier: "verifier",
        redirectUri: `${SITE}/mcp/oauth/callback`,
        createdAt: Date.now(),
      }),
    );
    await asBob(t).mutation(api.mcpServers.updateServer, { id, url: NEW_URL });

    const sent = fakeNetwork();
    const error = await asBob(t)
      .action(api.mcpOAuthFlow.finishOAuth, { state: "state-1", code: "code-1", iss: [] })
      .catch(dataOf);
    expect(error).toBe("This sign-in link was already used or has expired. Check the connection in Integrations.");
    expect(sent).toEqual([]);
    const row = await read(t, id);
    expect(row.oauth?.connected).toBe(false);
    expect(row.oauth?.accessTokenCipher).toBeUndefined();
  });

  test("one open for the same address survives a rename", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, await signedIn());
    const flowId = await t.run((ctx) =>
      ctx.db.insert("mcpOAuthFlows", {
        userId: "bob",
        serverId: id,
        state: "state-1",
        codeVerifier: "verifier",
        redirectUri: `${SITE}/mcp/oauth/callback`,
        createdAt: Date.now(),
      }),
    );
    await asBob(t).mutation(api.mcpServers.updateServer, { id, name: "Renamed", url: MCP_URL });
    expect(await t.run((ctx) => ctx.db.get(flowId))).not.toBeNull();
  });

  test("one still starting is refused, and the server stays as edited", async () => {
    const t = setup();
    await seat(t);
    const id = await addRow(t, { authMode: "oauth", headers: [] });
    const AUTH = "https://auth.example.com";
    let edited = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!edited) {
          edited = true;
          await asBob(t).mutation(api.mcpServers.updateServer, { id, url: NEW_URL });
        }
        if (url.includes("oauth-protected-resource")) {
          return Response.json({ resource: MCP_URL, authorization_servers: [AUTH] });
        }
        if (url.includes(".well-known")) {
          return Response.json({
            issuer: AUTH,
            authorization_endpoint: `${AUTH}/authorize`,
            token_endpoint: TOKEN_URL,
            registration_endpoint: `${AUTH}/register`,
            code_challenge_methods_supported: ["S256"],
          });
        }
        return Response.json({ client_id: "client-2" }, { status: 201 });
      }),
    );
    const error = await asBob(t).action(api.mcpOAuthFlow.startOAuth, { id }).catch(dataOf);
    expect(edited).toBe(true);
    expect(error).toBe("Try connecting again. The server's address changed while the sign-in was starting.");
    const row = await read(t, id);
    expect(row.url).toBe(NEW_URL);
    expect(row.oauth).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query("mcpOAuthFlows").collect())).toEqual([]);
  });
});

describe("connectorHeaderCount", () => {
  async function addListing(t: T, composio?: Doc<"integrations">["composio"]) {
    return await t.run((ctx) =>
      ctx.db.insert("integrations", {
        userId: "admin",
        name: "Listing",
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
        ...(composio ? { composio } : {}),
      }),
    );
  }

  test("counts connector installs that still carry the header, and nothing else", async () => {
    const t = setup();
    const connector = await addListing(t, { slug: "gmail", authConfigId: "ac_1", mcpServerId: "ms_1" });
    const vendor = await addListing(t);
    const removed = await addListing(t);
    await t.run((ctx) => ctx.db.delete(removed));
    const count = () => t.query(internal.mcpServers.connectorHeaderCount, {});

    // A user's own x-api-key, on a hand-added server and on a vendor listing.
    await addRow(t, await withKeys("x-api-key"));
    await addRow(t, { ...(await withKeys("x-api-key")), integrationId: vendor });
    // Connector installs without the header.
    await addRow(t, { headers: [], integrationId: connector });
    await addRow(t, { composio: { toolkit: "gmail", status: "connected" } });
    expect(await count()).toEqual({ count: 0, truncated: false });

    await addRow(t, { ...(await withKeys("X-API-Key")), integrationId: connector });
    await addRow(t, { ...(await withKeys("x-api-key")), integrationId: removed });
    await addRow(t, { ...(await withKeys("x-api-key")), composio: { connected: true } });
    expect(await count()).toEqual({ count: 3, truncated: false });
  });

  test("says when there were more servers than it reads", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (let i = 0; i <= 5000; i += 1) {
        await ctx.db.insert("mcpServers", {
          userId: "bob",
          name: "Tracker",
          url: MCP_URL,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });
    expect(await t.query(internal.mcpServers.connectorHeaderCount, {})).toEqual({
      count: 0,
      truncated: true,
    });
  });
});
