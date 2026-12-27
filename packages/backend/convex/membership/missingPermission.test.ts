/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import { decryptSecret, encryptSecret } from "../inference/crypto";
import { createMcpGatewayTools, MCP_CALL_TOOL_NAME } from "../inference/mcp";
import schema from "../schema";

/* A tool can need a permission the sign-in doesn't have. The service here is a
   fake that follows the MCP spec: it refuses the call and names what's missing,
   and a token is good for exactly what the person allowed. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob" };
const SITE = "https://mcp.example.com";
const HOME = `${SITE}/mcp`;
const AUTH = "https://auth.example.com";
/** The service's tools, and the permission each one needs. */
const TOOLS: Record<string, string> = { find_assets: "read", close_order: "write", delete_order: "admin" };

type Service = {
  /** Permissions its sign-in server registers an app for. */
  registers?: string[];
  /** The permission it takes to list the tools. */
  toList?: string;
  /** What a refusal says besides that a permission is missing. */
  names?: (permission: string) => string;
  /** Happens while a refusal is on its way. */
  meanwhile?: () => Promise<unknown>;
};

/** Answers for the service, and keeps what FES AI registered for. The server
 *  lists only "read" as what it needs. */
function service({
  registers = ["read", "write", "admin"],
  toList = "read",
  names = (permission) => `, scope="${permission}"`,
  meanwhile,
}: Service = {}) {
  const registered: string[] = [];
  const signIn: Record<string, (body: string) => Response> = {
    "/.well-known/oauth-authorization-server": () =>
      Response.json({
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        registration_endpoint: `${AUTH}/register`,
      }),
    "/register": (body) => {
      const { scope } = JSON.parse(body) as { scope: string };
      registered.push(scope);
      return scope.split(" ").every((name) => registers.includes(name))
        ? Response.json({ client_id: "client-1" }, { status: 201 })
        : Response.json({ error: "invalid_client_metadata" }, { status: 400 });
    },
    // The code spells out what the person allowed.
    "/token": (body) => {
      const allowed = new URLSearchParams(body).get("code")!;
      return Response.json({ access_token: allowed.replaceAll(" ", "+"), scope: allowed });
    },
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = String(init?.body ?? "{}");
    if (url.origin === AUTH) return signIn[url.pathname](body);
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return Response.json({ resource: SITE, authorization_servers: [AUTH], scopes_supported: ["read"] });
    }
    const { id, method, params } = JSON.parse(body) as { id?: number; method: string; params?: { name?: string } };
    const held = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "").split("+");
    const needed = method === "tools/list" ? toList : TOOLS[params?.name ?? ""];
    if (needed && !held?.includes(needed)) {
      await meanwhile?.();
      return new Response("Forbidden", {
        status: 403,
        headers: { "WWW-Authenticate": `Bearer error="insufficient_scope"${names(needed)}` },
      });
    }
    const result =
      method === "tools/list"
        ? { tools: Object.keys(TOOLS).map((name) => ({ name })) }
        : { content: [{ type: "text", text: "Done." }] };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  return registered;
}

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type ServerId = Id<"mcpServers">;

const addServer = (t: T, row: Partial<Doc<"mcpServers">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: HOME,
      enabled: true,
      authMode: "oauth",
      headers: [],
      createdAt: 1,
      updatedAt: 1,
      ...row,
    }),
  );

/** Bob presses Connect or Reconnect, and lands on the service's page. */
async function press(t: T, id: ServerId) {
  const { authorizationUrl } = await t.withIdentity(BOB).action(api.mcpOAuthFlow.startOAuth, { id });
  const page = new URL(authorizationUrl).searchParams;
  return { asksFor: page.get("scope") ?? "", state: page.get("state")! };
}
/** He allows what it asks for, or something else. Answers what it asked for. */
async function signIn(t: T, id: ServerId, allows?: string) {
  const { asksFor, state } = await press(t, id);
  await t
    .withIdentity(BOB)
    .action(api.mcpOAuthFlow.finishOAuth, { state, code: allows ?? asksFor, iss: [] });
  return asksFor;
}
async function connected(t: T) {
  const id = await addServer(t);
  await signIn(t, id);
  return id;
}

/** A reply runs a tool. Answers what the model reads, and saves how it went
 *  like a chat does. */
async function run(t: T, id: ServerId, tool: string): Promise<string> {
  const row = (await t.run((ctx) => ctx.db.get(id)))!;
  const token = row.oauth?.accessTokenCipher ? await decryptSecret(row.oauth.accessTokenCipher) : "a-key";
  const server = {
    id,
    revision: await mcpServerRevision(row),
    name: row.name,
    url: row.url,
    headers: [{ key: "Authorization", value: `Bearer ${token}` }],
  };
  const { tools } = createMcpGatewayTools({
    resolveServers: async () => [server],
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async () => {},
    onServerResult: async ({ id: _id, revision, ...result }) => {
      await t.mutation(internal.mcpServers.recordConnectionResult, {
        id,
        at: 9,
        expectedServerRevision: revision,
        ...result,
      });
    },
  });
  const { execute } = tools[MCP_CALL_TOOL_NAME];
  return await (execute as (input: unknown) => Promise<string>)({ integration: "Tracker", tool });
}

/** What the list shows for Bob's server. */
async function shown(t: T) {
  const [{ oauthConnected, needsReauth, needsPermission, lastError }] = await t
    .withIdentity(BOB)
    .query(api.mcpServers.listServers, {});
  return { oauthConnected, needsReauth, needsPermission, lastError };
}
const WORKS = { oauthConnected: true, needsReauth: false, needsPermission: false, lastError: undefined };
const WANTS_MORE = { ...WORKS, needsPermission: true };

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("CONVEX_SITE_URL", "https://deploy.example.com");
  vi.stubEnv("SITE_URL", "https://app.example.com");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a tool that needs another permission", () => {
  test("is refused, and the rest of the server goes on working", async () => {
    const t = setup();
    service();
    const id = await connected(t);

    const read = await run(t, id, "close_order");
    expect(read).toContain("It needs a permission the user's sign-in or key doesn't have: write");
    expect(read).toContain("nothing was done");
    expect(read).toContain("sign in again on the Integrations page");
    expect(read).not.toContain("missingScope");
    expect(await shown(t)).toEqual(WANTS_MORE);

    expect(await run(t, id, "find_assets")).toContain("Done.");
    expect(await shown(t)).toEqual(WANTS_MORE);
  });

  test("works after signing in again, which asks for the permission too", async () => {
    const t = setup();
    const registered = service();
    const id = await connected(t);
    await run(t, id, "close_order");

    expect(await signIn(t, id)).toBe("read write");
    expect(registered).toEqual(["read", "read write"]);
    expect(await shown(t)).toEqual(WORKS);
    expect(await run(t, id, "close_order")).toContain("Done.");
    expect(await run(t, id, "find_assets")).toContain("Done.");
  });

  test("is asked for together with the others that were refused", async () => {
    const t = setup();
    service();
    const id = await connected(t);
    await run(t, id, "close_order");
    await run(t, id, "delete_order");
    expect((await signIn(t, id)).split(" ").sort()).toEqual(["admin", "read", "write"]);
  });

  test("shows even when the service doesn't name it", async () => {
    const t = setup();
    service({ names: () => "" });
    const id = await connected(t);
    await run(t, id, "close_order");
    expect(await shown(t)).toEqual(WANTS_MORE);
    expect(await signIn(t, id)).toBe("read");
    expect(await shown(t)).toEqual(WORKS);
  });

  test("isn't noted on a newer sign-in than the one that was refused", async () => {
    const t = setup();
    const id = await addServer(t);
    service({ meanwhile: () => signIn(t, id, "read admin") });
    await signIn(t, id);
    await run(t, id, "close_order");
    expect(await shown(t)).toEqual(WORKS);
  });
});

describe("signing in again", () => {
  test("asks for what was allowed before, so none of it is lost", async () => {
    const t = setup();
    service();
    const id = await connected(t);
    await run(t, id, "close_order");
    await signIn(t, id);
    expect(await signIn(t, id)).toBe("read write");
  });

  test("asks for what the person had added on the service's page", async () => {
    const t = setup();
    service();
    const id = await addServer(t);
    expect(await signIn(t, id, "read admin")).toBe("read");
    expect(await signIn(t, id)).toBe("read admin");
  });

  test.each<[string, (t: T, id: ServerId) => Promise<unknown>]>([
    ["disconnecting", (t, id) => t.withIdentity(BOB).mutation(api.mcpOAuthFlow.disconnectOAuth, { id })],
    [
      "a new address",
      (t, id) =>
        t.withIdentity(BOB).mutation(api.mcpServers.updateServer, { id, url: `${SITE}/v2`, headers: [] }),
    ],
  ])("starts from the server's own list after %s", async (_label, leave) => {
    const t = setup();
    service();
    const id = await connected(t);
    await run(t, id, "close_order");
    await signIn(t, id);
    await run(t, id, "delete_order");
    await leave(t, id);
    expect(await shown(t)).toEqual({ ...WORKS, oauthConnected: false });
    expect(await signIn(t, id)).toBe("read");
  });

  test("does without the extra permission when the service won't register for it", async () => {
    const t = setup();
    const registered = service({ registers: ["read"] });
    const id = await connected(t);
    await run(t, id, "close_order");
    expect(await signIn(t, id)).toBe("read");
    expect(registered).toEqual(["read", "read write", "read"]);
  });

  test("does without it the next time when the service's page turns it down", async () => {
    const t = setup();
    service();
    const id = await connected(t);
    await run(t, id, "close_order");
    const { asksFor, state } = await press(t, id);
    expect(asksFor).toBe("read write");
    await t.fetch(`/mcp/oauth/callback?${new URLSearchParams({ state, error: "invalid_scope" })}`);

    expect(await run(t, id, "find_assets")).toContain("Done.");
    expect(await signIn(t, id)).toBe("read");
  });
});

describe("a server that won't list its tools without another permission", () => {
  const testConnection = (t: T, id: ServerId) =>
    t.withIdentity(BOB).action(api.mcpServers.testConnection, { id, url: HOME, headers: [] });

  test("says so for a sign-in, and Reconnect asks for it", async () => {
    const t = setup();
    service({ toList: "admin" });
    const id = await connected(t);
    const message = "This server needs another permission. Reconnect to allow it.";
    const row = { ...WANTS_MORE, needsReauth: true, lastError: message };

    expect(await run(t, id, "find_assets")).toContain("sign in again on the Integrations page");
    expect(await shown(t)).toEqual(row);
    expect((await testConnection(t, id)).error).toBe(message);
    expect(await shown(t)).toEqual(row);

    expect(await signIn(t, id)).toBe("read admin");
    expect(await shown(t)).toEqual(WORKS);
    expect((await testConnection(t, id)).ok).toBe(true);
  });

  test("says so for a key", async () => {
    const t = setup();
    service({ toList: "admin" });
    const headers = [{ key: "Authorization", valueCipher: await encryptSecret("Bearer a-key") }];
    const id = await addServer(t, { authMode: "headers", headers });
    const message = "Your key doesn't have a permission this server needs. Use one that has it.";
    await run(t, id, "find_assets");
    expect(await shown(t)).toMatchObject({ needsReauth: true, needsPermission: false, lastError: message });
  });
});

test("a key without the permission for one tool still works for the others", async () => {
  const t = setup();
  service({ toList: "a-key" });
  const headers = [{ key: "Authorization", valueCipher: await encryptSecret("Bearer a-key") }];
  const id = await addServer(t, { authMode: "headers", headers, lastConnectedAt: 5 });
  expect(await run(t, id, "close_order")).toContain("use a key that has it");
  expect(await shown(t)).toMatchObject({ needsReauth: false, needsPermission: false, lastError: undefined });
});
