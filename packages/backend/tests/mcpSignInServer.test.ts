import { afterEach, describe, expect, test } from "bun:test";

import { answerIsFrom, discoverAndRegister, discoverAuthServer } from "../convex/inference/mcpOAuth";

/* Which sign-in server a custom MCP server uses, and what it is asked for.
   Its documents count only when they are about the address they were asked
   for, and the answer to a sign-in only when it comes from the server the
   person was sent to. Nothing here touches the network. */

const MCP = "https://mcp.example.com/mcp";
const AUTH = "https://auth.example.com";
const RESOURCE_DOC = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Serves these JSON documents and nothing else. */
function serve(documents: Record<string, unknown>) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const found = documents[String(input)];
    return found ? Response.json(found) : new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const signInDoc = (issuer: unknown, extra: Record<string, unknown> = {}) => ({
  ...(issuer === undefined ? {} : { issuer }),
  authorization_endpoint: "https://auth.example.com/authorize",
  token_endpoint: "https://auth.example.com/token",
  ...extra,
});

const pointsTo = (server: string, resource: unknown = MCP) => ({
  resource,
  authorization_servers: [server],
});

describe("a sign-in document", () => {
  test("gives the server's name, and whether it sends that name back", async () => {
    serve({
      [RESOURCE_DOC]: pointsTo(AUTH),
      [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc(AUTH, {
        authorization_response_iss_parameter_supported: true,
      }),
    });
    expect(await discoverAuthServer(MCP)).toMatchObject({ issuer: AUTH, returnsIssuer: true });
  });

  test.each([
    ["with a last slash", `${AUTH}/`, AUTH],
    ["without one", AUTH, `${AUTH}/`],
  ])("keeps its name exactly as written, %s", async (_label, issuer, listedAs) => {
    serve({
      [RESOURCE_DOC]: pointsTo(listedAs),
      [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc(issuer),
    });
    expect(await discoverAuthServer(MCP)).toMatchObject({ issuer, returnsIssuer: false });
  });

  test("without a name goes by the address it was asked for", async () => {
    serve({
      [RESOURCE_DOC]: pointsTo(AUTH),
      [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc(undefined),
    });
    expect((await discoverAuthServer(MCP)).issuer).toBe(AUTH);
  });

  test.each([
    ["another site", "https://login.example.org"],
    ["a neighbouring host", "https://auth.example.com.example.org"],
    ["another path", `${AUTH}/tenant`],
    ["plain http", "http://auth.example.com"],
  ])("that names %s isn't used", async (_label, issuer) => {
    serve({
      [RESOURCE_DOC]: pointsTo(AUTH),
      [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc(issuer),
    });
    await expect(discoverAuthServer(MCP)).rejects.toThrow(
      "OAuth won't work with this server. Its sign-in details don't match its address.",
    );
  });

  test("that names another server gives way to one that doesn't", async () => {
    serve({
      [RESOURCE_DOC]: pointsTo(AUTH),
      [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc("https://login.example.org"),
      [`${AUTH}/.well-known/openid-configuration`]: signInDoc(AUTH, {
        token_endpoint: "https://auth.example.com/oidc/token",
      }),
    });
    expect((await discoverAuthServer(MCP)).tokenEndpoint).toBe("https://auth.example.com/oidc/token");
  });
});

describe("a sign-in server with a path", () => {
  const TENANT = `${AUTH}/tenant`;

  test.each([
    ["before the path", `${AUTH}/.well-known/oauth-authorization-server/tenant`],
    ["before the path, as OpenID", `${AUTH}/.well-known/openid-configuration/tenant`],
    ["after the path, as OpenID", `${AUTH}/tenant/.well-known/openid-configuration`],
  ])("is found with the well-known part %s", async (_label, address) => {
    serve({ [RESOURCE_DOC]: pointsTo(TENANT), [address]: signInDoc(TENANT) });
    expect((await discoverAuthServer(MCP)).issuer).toBe(TENANT);
  });

  test("is found when its own address ends in a slash", async () => {
    serve({
      [RESOURCE_DOC]: pointsTo(`${TENANT}/`),
      [`${AUTH}/.well-known/oauth-authorization-server/tenant`]: signInDoc(`${TENANT}/`),
    });
    expect((await discoverAuthServer(MCP)).issuer).toBe(`${TENANT}/`);
  });

  test("falls back to the host's own document, under the host's own name", async () => {
    const root = `${AUTH}/.well-known/oauth-authorization-server`;
    serve({ [RESOURCE_DOC]: pointsTo(TENANT), [root]: signInDoc(AUTH) });
    expect((await discoverAuthServer(MCP)).issuer).toBe(AUTH);
  });

  test("can't speak for the whole host", async () => {
    serve({
      [RESOURCE_DOC]: pointsTo(TENANT),
      [`${AUTH}/.well-known/oauth-authorization-server/tenant`]: signInDoc(AUTH),
    });
    await expect(discoverAuthServer(MCP)).rejects.toThrow("OAuth won't work with this server.");
  });
});

describe("the permissions a sign-in asks for", () => {
  const documents = (needs: unknown, offers: unknown) => ({
    [RESOURCE_DOC]: { ...pointsTo(AUTH), scopes_supported: needs },
    [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc(AUTH, {
      scopes_supported: offers,
      registration_endpoint: REGISTER,
    }),
  });
  const REGISTER = `${AUTH}/register`;

  test.each<[string, unknown, unknown, string[] | undefined]>([
    ["are the ones the server needs", ["mcp"], ["api", "mcp", "admin"], ["mcp"]],
    ["are the server's own, even if its sign-in doesn't list them", ["mcp"], ["openid"], ["mcp"]],
    ["are the server's own when its sign-in lists none", ["read", "write"], undefined, ["read", "write"]],
    ["include staying signed in", ["mcp"], ["openid", "offline_access"], ["mcp", "offline_access"]],
    ["include that once", ["offline_access", "mcp"], ["offline_access"], ["offline_access", "mcp"]],
    ["are everything listed when the server doesn't say", undefined, ["read", "admin"], ["read", "admin"]],
    ["are everything listed when the server names none", [], ["read", "admin"], ["read", "admin"]],
    ["are left out when nobody says", undefined, undefined, undefined],
    ["skip what isn't a name", ["mcp", 7, null, ""], ["mcp", "admin"], ["mcp"]],
  ])("%s", async (_label, needs, offers, asked) => {
    serve(documents(needs, offers));
    expect((await discoverAuthServer(MCP)).scopesSupported).toEqual(asked);
  });

  test("are the same when FES AI registers", async () => {
    const pages: Record<string, unknown> = documents(["mcp"], ["mcp", "admin", "offline_access"]);
    let sent: { scope?: string } = {};
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== REGISTER) {
        const found = pages[String(input)];
        return found ? Response.json(found) : new Response(null, { status: 404 });
      }
      sent = JSON.parse(String(init?.body));
      return Response.json({ client_id: "client-1" }, { status: 201 });
    }) as typeof fetch;
    const { client } = await discoverAndRegister({ mcpUrl: MCP, redirectUri: "https://fes-ai.example/callback" });
    expect(sent.scope).toBe("mcp offline_access");
    expect(client.scope).toBe("mcp offline_access");
  });
});

describe("the address the documents are about", () => {
  const documents = (resource: unknown) => ({
    [RESOURCE_DOC]: pointsTo(AUTH, resource),
    [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc(AUTH),
  });

  test.each([
    ["the server itself", MCP],
    ["the server with a last slash", `${MCP}/`],
    ["its host", "https://mcp.example.com"],
    ["its host in capitals", "https://MCP.example.com/"],
  ])("may be %s", async (_label, resource) => {
    serve(documents(resource));
    expect((await discoverAuthServer(MCP)).resource).toBe(resource);
  });

  test("may have an @ in its path", async () => {
    const server = "https://mcp.example.com/@acme/mcp";
    serve({
      ["https://mcp.example.com/.well-known/oauth-protected-resource/@acme/mcp"]: pointsTo(AUTH, server),
      [`${AUTH}/.well-known/oauth-authorization-server`]: signInDoc(AUTH),
    });
    expect((await discoverAuthServer(server)).resource).toBe(server);
  });

  test("defaults to the server when they don't say", async () => {
    serve(documents(undefined));
    expect((await discoverAuthServer(MCP)).resource).toBe(MCP);
  });

  test.each([
    ["another host", "https://api.example.org/mcp"],
    ["another port", "https://mcp.example.com:8443/mcp"],
    ["another path", "https://mcp.example.com/sse"],
    ["a path that only starts the same", "https://mcp.example.com/mc"],
    ["a longer path", "https://mcp.example.com/mcp/other"],
    ["not an address", "mcp"],
    ["the server with a user name", "https://login.example.org@mcp.example.com/mcp"],
    ["the server with a password", "https://:login.example.org@mcp.example.com/mcp"],
    ["the server with a part after a #", `${MCP}#tools`],
    ["the server with an empty part after a #", `${MCP}#`],
  ])("can't be %s", async (_label, resource) => {
    serve(documents(resource));
    await expect(discoverAuthServer(MCP)).rejects.toThrow(
      "Check the server URL. This server's sign-in details are for a different address.",
    );
  });
});

describe("the answer to a sign-in", () => {
  const always = { issuer: AUTH, returnsIssuer: true };
  const maybe = { issuer: AUTH, returnsIssuer: false };
  const named = (...names: string[]) =>
    new URLSearchParams([["code", "code-1"], ...names.map((name) => ["iss", name])]);

  test("counts when it names the server the person was sent to", () => {
    expect(answerIsFrom(always, named(AUTH))).toBe(true);
    expect(answerIsFrom(maybe, named(AUTH))).toBe(true);
  });

  test("may leave the name out unless the server said it always sends it", () => {
    expect(answerIsFrom(maybe, named())).toBe(true);
    expect(answerIsFrom(always, named())).toBe(false);
  });

  test.each([
    "https://login.example.org",
    `${AUTH}/`,
    "https://AUTH.example.com",
    "https://auth.example.com:443",
    `${AUTH}/tenant`,
    "",
  ])("doesn't count when it names %p", (name) => {
    expect(answerIsFrom(always, named(name))).toBe(false);
    expect(answerIsFrom(maybe, named(name))).toBe(false);
  });

  test("doesn't count when it names two", () => {
    expect(answerIsFrom(always, named(AUTH, "https://login.example.org"))).toBe(false);
    expect(answerIsFrom(maybe, named("https://login.example.org", AUTH))).toBe(false);
    expect(answerIsFrom(maybe, named(AUTH, AUTH))).toBe(false);
  });

  test("doesn't count when nobody noted where the person was sent", () => {
    expect(answerIsFrom({}, named())).toBe(false);
    expect(answerIsFrom({}, named(AUTH))).toBe(false);
  });
});
