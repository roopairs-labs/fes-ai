import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { codeChallengeS256 } from "../inference/mcpOAuth";
import { as, seedWorkspace, setup, type T } from "./invites.fixtures";

const AUTH = "https://auth.acme-jobs.example";
const MCP = "https://mcp.acme-jobs.example/mcp";
const SITE = "https://backend.example.com";
const CALLBACK = `${SITE}/mcp/oauth/callback`;
const REGISTERED = "acme-jobs-public";
const DYNAMIC = "acme-jobs-legacy";
const NOT_CONFIGURED = "This connection can't be set up right now. Ask your workspace admin for help.";

const configure = (id: unknown, mcpUrl = MCP) =>
  vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify([{ mcpUrl, oauthClientId: id }]));

async function addServer(url = MCP) {
  const t = setup();
  const { seats } = await seedWorkspace(t, "Acme Jobs", [["ann", "owner"], ["cat", "member"]]);
  const id = await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "cat",
      name: "Acme Jobs",
      url,
      enabled: true,
      authMode: "oauth",
      headers: [],
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  return { t, id, seat: seats.cat! };
}

async function connect(t: T, id: Id<"mcpServers">) {
  const { authorizationUrl } = await as(t, "cat").action(api.mcpOAuthFlow.startOAuth, { id });
  return new URL(authorizationUrl);
}

function callback(t: T, state: string, iss = AUTH) {
  return t.fetch(`/mcp/oauth/callback?${new URLSearchParams({ code: "acme-code", state, iss })}`);
}

async function finish(t: T, authorization: URL) {
  const response = await callback(t, authorization.searchParams.get("state")!);
  expect(response.status).toBe(302);
  const page = new URL(response.headers.get("Location")!);
  expect(page.pathname).toBe("/connectors/verify");
  const values = new URLSearchParams(page.hash.slice(1));
  return as(t, "cat").action(api.mcpOAuthFlow.finishOAuth, {
    state: values.get("state")!,
    code: values.get("code")!,
    iss: values.getAll("iss"),
  });
}

function provider({ dcr = true, resource = MCP, unknownClient = false } = {}) {
  const requests: string[] = [];
  const posts: { path: string; form: URLSearchParams; authorization: string | null }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    requests.push(url);
    if (url.startsWith("https://mcp.acme-jobs.example/.well-known/oauth-protected-resource")) {
      return Response.json({
        resource,
        authorization_servers: [AUTH],
        scopes_supported: ["jobs:read"],
      });
    }
    if (url === `${AUTH}/.well-known/oauth-authorization-server`) {
      return Response.json({
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        revocation_endpoint: `${AUTH}/revoke`,
        ...(dcr ? { registration_endpoint: `${AUTH}/register` } : {}),
        authorization_response_iss_parameter_supported: true,
        scopes_supported: ["jobs:read", "offline_access"],
      });
    }
    if (url === resource) {
      const { id, method } = JSON.parse(String(init?.body));
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: method === "tools/list" ? { tools: [{ name: "list_jobs" }] } : {},
      });
    }
    if (url.startsWith(`${AUTH}/`) && init?.method === "POST") {
      const path = new URL(url).pathname;
      const form = new URLSearchParams(String(init.body ?? ""));
      posts.push({ path, form, authorization: new Headers(init.headers).get("Authorization") });
      if (path === "/register") return Response.json({ client_id: DYNAMIC }, { status: 201 });
      if (path === "/revoke") return new Response();
      if (path === "/token") {
        if (unknownClient) {
          return Response.json({ error: "invalid_client", error_description: "Client not found" }, { status: 401 });
        }
        if (form.get("grant_type") === "refresh_token") {
          return Response.json({ access_token: "fresh-access", refresh_token: "fresh-refresh", expires_in: 3600 });
        }
        return Response.json({ access_token: "acme-access", refresh_token: "acme-refresh", expires_in: 1 });
      }
    }
    return new Response(null, { status: 404 });
  });
  return { requests, posts };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("FES_CONNECTED_APPS", "");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa("f".repeat(32)));
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  vi.stubEnv("SITE_URL", "https://app.example.com");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([true, false])("uses the configured public client with DCR advertised: %s", async (dcr) => {
  configure(REGISTERED);
  const fake = provider({ dcr });
  const { t, id } = await addServer();
  const authorization = await connect(t, id);
  expect(authorization.origin + authorization.pathname).toBe(`${AUTH}/authorize`);
  expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
    client_id: REGISTERED,
    response_type: "code",
    redirect_uri: CALLBACK,
    code_challenge_method: "S256",
    resource: MCP,
    scope: "jobs:read offline_access",
  });
  expect(authorization.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(fake.posts).toEqual([]);

  configure("replacement-client");
  expect(await finish(t, authorization)).toEqual({ name: "Acme Jobs" });
  expect(fake.posts.map(({ path }) => path)).toEqual(["/token"]);
  const { form, authorization: authHeader } = fake.posts[0]!;
  expect(Object.fromEntries(form)).toMatchObject({
    grant_type: "authorization_code",
    client_id: REGISTERED,
    code: "acme-code",
    redirect_uri: CALLBACK,
    resource: MCP,
  });
  expect(await codeChallengeS256(form.get("code_verifier")!)).toBe(authorization.searchParams.get("code_challenge"));
  expect(form.has("client_secret")).toBe(false);
  expect(authHeader).toBeNull();
  const saved = await t.run((ctx) => ctx.db.get(id));
  expect(saved?.oauth).toMatchObject({ clientId: REGISTERED, connected: true });
  expect(saved?.oauth?.clientSecretCipher).toBeUndefined();
});

test("a different path still registers dynamically", async () => {
  const other = `${MCP}/other`;
  configure(REGISTERED);
  const fake = provider({ resource: other });
  const { t, id } = await addServer(other);
  expect((await connect(t, id)).searchParams.get("client_id")).toBe(DYNAMIC);
  expect(fake.posts.map(({ path }) => path)).toEqual(["/register"]);
});

test("a malformed client ID fails before discovery and never falls back to DCR", async () => {
  configure({ id: "not-a-string" });
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const fake = provider();
  const { t, id } = await addServer();
  await expect(connect(t, id)).rejects.toMatchObject({ data: NOT_CONFIGURED });
  expect(fake.requests).toEqual([]);
  expect(warnings).toHaveBeenCalledWith(expect.stringMatching(/\[connected apps\].*entry 0.*oauthClientId/));
  expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ lastError: NOT_CONFIGURED });
});

test("a registered client cannot start with a plain HTTP callback", async () => {
  configure(REGISTERED);
  vi.stubEnv("CONVEX_SITE_URL", "http://backend.example.com");
  const fake = provider();
  const { t, id } = await addServer();
  await expect(connect(t, id)).rejects.toMatchObject({ data: NOT_CONFIGURED });
  expect(fake.requests).toEqual([]);
});

test("a registered sign-in still checks the discovery resource and the callback's issuer and state", async () => {
  configure(REGISTERED);
  const { t, id } = await addServer();
  provider({ resource: "https://other.acme-jobs.example/mcp" });
  await expect(connect(t, id)).rejects.toThrow("sign-in details are for a different address");

  const fake = provider();
  const authorization = await connect(t, id);
  const state = authorization.searchParams.get("state")!;
  expect(await (await callback(t, "not-the-state")).text()).toContain("already used or has expired");
  expect(await (await callback(t, state, "https://other.acme-jobs.example")).text()).toContain(
    "confirm which service this sign-in came from",
  );
  expect(fake.posts).toEqual([]);
  expect((await t.run((ctx) => ctx.db.get(id)))?.oauth).toBeUndefined();
});

test("an unknown client at the token endpoint shows a setup error without retrying or registering", async () => {
  configure("unknown-client");
  const fake = provider({ unknownClient: true });
  const { t, id } = await addServer();
  const authorization = await connect(t, id);
  await expect(finish(t, authorization)).rejects.toMatchObject({ data: NOT_CONFIGURED });
  expect(fake.posts.map(({ path }) => path)).toEqual(["/token"]);
  expect((await t.run((ctx) => ctx.db.get(id)))?.oauth).toBeUndefined();
  const retried = await callback(t, authorization.searchParams.get("state")!);
  expect(await retried.text()).toContain("already used or has expired");
});

test("an unconfigured app still reports its dynamic client's token error as before", async () => {
  const fake = provider({ unknownClient: true });
  const { t, id } = await addServer();
  const authorization = await connect(t, id);
  await expect(finish(t, authorization)).rejects.toThrow("The server turned this sign-in down (invalid_client).");
  expect(fake.posts.map(({ path }) => path)).toEqual(["/register", "/token"]);
});

test.each([REGISTERED, DYNAMIC])("refresh and revocation keep using the saved client: %s", async (original) => {
  if (original === REGISTERED) configure(original);
  const fake = provider();
  const { t, id, seat } = await addServer();
  await finish(t, await connect(t, id));

  configure("different-client");
  fake.posts.length = 0;
  const result = await as(t, "cat").action(api.mcpServers.testConnection, { id, url: MCP });
  expect(result).toMatchObject({ ok: true, toolCount: 1 });
  expect((await t.run((ctx) => ctx.db.get(id)))?.oauth?.clientId).toBe(original);
  await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seat });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  expect(fake.posts.map(({ path, form }) => [path, form.get("client_id")])).toEqual([
    ["/token", original],
    ["/revoke", original],
    ["/revoke", original],
  ]);
  expect(fake.posts[0]?.form.get("grant_type")).toBe("refresh_token");
  expect(fake.posts[0]?.form.get("resource")).toBe(MCP);
  expect(fake.posts.slice(1).map(({ form }) => form.get("token"))).toEqual(["fresh-refresh", "fresh-access"]);
  expect(fake.posts.every(({ authorization }) => authorization === null)).toBe(true);
  expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
});

test("an admin scan never registers a new client for the configured address", async () => {
  configure(REGISTERED);
  const fake = provider();
  const { t } = await addServer();
  await expect(as(t, "ann").action(api.integrationScan.startScanOAuth, { url: MCP })).rejects.toThrow(
    "Add its tools manually or import a tool list",
  );
  expect(fake.requests).toEqual([]);
});
