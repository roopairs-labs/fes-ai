/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* What a person is told when Connect can't sign them in to an MCP server.
   Convex hides the text of any error that isn't a ConvexError in production.
   The two servers here are fakes. */

// Asked only when billing is on, which is off in every other test here.
vi.mock("autumn-js", () => ({
  Autumn: class {
    check = async () => ({ data: { allowed: false }, error: null });
  },
}));

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob" };
const MCP = "https://mcp.example.com";
const AUTH = "https://auth.example.com";
const REGISTER = `${AUTH}/register`;
const MCP_DOWN =
  "Couldn't reach mcp.example.com. Check the server URL, or try again in a moment.";
const AUTH_DOWN = "Couldn't reach auth.example.com. Try again in a moment.";
const NO_OAUTH =
  "This server doesn't offer OAuth. Set it up again without OAuth, and add an API key if it needs one.";
const NOT_APPROVED =
  "This service only lets approved apps sign in, and FES AI isn't approved there yet. If it offers an API key, use that instead.";
const NO_CLIENT = "OAuth won't work with this server. It didn't give FES AI a client ID.";
const UNUSABLE =
  "OAuth won't work with this server. Its sign-in details use an address FES AI can't open.";

type Answer = (init?: RequestInit) => Response | Promise<Response>;
type Network = Record<string, Answer>;

const json = (body: unknown, status = 200): Answer => () => Response.json(body, { status });
const page = (status: number): Answer => () => new Response("<h1>Hello</h1>", { status });
const offline: Answer = () => Promise.reject(new TypeError("fetch failed"));
/** Rejects once the request is given up on, like fetch does. */
const givenUp = (init?: RequestInit) =>
  new Promise<never>((_, reject) =>
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
  );
const silent: Answer = (init) => givenUp(init);
/** Sends people on, but holds on to its own page until time is up. */
const slowMove = (location: string): Answer => (init) =>
  new Response(new ReadableStream({ cancel: () => givenUp(init).catch(() => {}) }), {
    status: 307,
    headers: { location },
  });
const stalled: Answer = (init) =>
  new Response(
    new ReadableStream({
      start: (body) => void givenUp(init).catch((error: unknown) => body.error(error)),
    }),
  );

const SIGN_IN = {
  issuer: AUTH,
  authorization_endpoint: `${AUTH}/authorize`,
  token_endpoint: `${AUTH}/token`,
  registration_endpoint: REGISTER,
};
/** A server that works, by the start of each address. The longest one counts. */
const WORKING: Network = {
  [MCP]: page(404),
  [`${MCP}/.well-known/oauth-protected-resource/mcp`]: json({ authorization_servers: [AUTH] }),
  [AUTH]: page(404),
  [`${AUTH}/.well-known/oauth-authorization-server`]: json(SIGN_IN),
  [REGISTER]: json({ client_id: "client-1" }, 201),
};

/** Like Convex's own fetch, this one only gives up on a signal that is set
 *  while it waits. One that was set before the call is ignored. */
function serve(changed: Network) {
  const network = { ...WORKING, ...changed };
  const starts = Object.keys(network).sort((a, b) => b.length - a.length);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    return await network[starts.find((start) => url.startsWith(start))!](init);
  });
}

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

/** Bob has a seat and a server he hasn't connected yet. */
async function addServer(t: T) {
  return await t.run(async (ctx) => {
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
    return await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: `${MCP}/mcp`,
      enabled: true,
      authMode: "oauth",
      headers: [],
      createdAt: 1,
      updatedAt: 1,
    });
  });
}

const connect = (t: T, id: Id<"mcpServers">) =>
  t.withIdentity(BOB).action(api.mcpOAuthFlow.startOAuth, { id });
/** What the app gets to show: a ConvexError's sentence, never a plain error's. */
const refusal = (t: T, id: Id<"mcpServers">) =>
  connect(t, id).then(
    () => "It connected.",
    (error: unknown) => (error instanceof ConvexError ? error.data : error),
  );
const openSignIns = (t: T) => t.run((ctx) => ctx.db.query("mcpOAuthFlows").collect());

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("CONVEX_SITE_URL", "https://deploy.example.com");
  vi.stubEnv("SITE_URL", "https://app.example.com");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  serve({});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const documents = `${AUTH}/.well-known/oauth-authorization-server`;
const resource = `${MCP}/.well-known/oauth-protected-resource/mcp`;
const openid = `${AUTH}/.well-known/openid-configuration`;
const invalid = (error: string, error_description?: string) =>
  json({ error, error_description }, 400);

describe("pressing Connect", () => {
  test.each<[string, Network, string]>([
    ["the server is offline", { [MCP]: offline, [resource]: offline }, MCP_DOWN],
    ["the server is down", { [MCP]: page(503), [resource]: page(503) }, MCP_DOWN],
    ["the server is too busy", { [MCP]: page(429), [resource]: page(429) }, MCP_DOWN],
    ["the server gives up waiting", { [MCP]: page(408), [resource]: page(408) }, MCP_DOWN],
    ["the sign-in server is offline", { [AUTH]: offline, [documents]: offline }, AUTH_DOWN],
    ["the sign-in server is down", { [AUTH]: page(502), [documents]: page(502) }, AUTH_DOWN],
    [
      "both have trouble, and the sign-in server had the last word",
      {
        [resource]: page(503),
        [`${MCP}/.well-known/oauth-protected-resource`]: json({ authorization_servers: [AUTH] }),
        [AUTH]: offline,
        [documents]: offline,
      },
      AUTH_DOWN,
    ],
    [
      "the sign-in server is down and an older page names another",
      { [documents]: page(503), [openid]: json({ ...SIGN_IN, issuer: "https://old.example.com" }) },
      AUTH_DOWN,
    ],
    ["the server has no sign-in", { [resource]: page(404) }, NO_OAUTH],
    ["the server answers everything with a web page", { [MCP]: page(200), [resource]: page(200) }, NO_OAUTH],
    [
      "the sign-in server is on a private address",
      { [resource]: json({ authorization_servers: ["https://10.0.0.5"] }) },
      UNUSABLE,
    ],
    ...["authorization_endpoint", "token_endpoint", "registration_endpoint"].map(
      (address): [string, Network, string] => [
        `the ${address} isn't on https`,
        { [documents]: json({ ...SIGN_IN, [address]: "http://auth.example.com/there" }) },
        UNUSABLE,
      ],
    ),
    [
      "there is no way to register",
      { [documents]: json({ ...SIGN_IN, registration_endpoint: undefined }) },
      NOT_APPROVED,
    ],
    ["only listed apps may come back", { [REGISTER]: invalid("invalid_redirect_uri", "Not on the list") }, NOT_APPROVED],
    ["registering needs a token", { [REGISTER]: json({ error: "invalid_token" }, 401) }, NOT_APPROVED],
    ["registering is forbidden", { [REGISTER]: page(403) }, NOT_APPROVED],
    ["registering fails on the way", { [REGISTER]: offline }, AUTH_DOWN],
    ["registering is down", { [REGISTER]: page(500) }, AUTH_DOWN],
    ["registering is too busy", { [REGISTER]: page(429) }, AUTH_DOWN],
    [
      "registering is refused with a reason",
      { [REGISTER]: invalid("invalid_client_metadata", "Add a logo first.") },
      "The server turned FES AI down: Add a logo first.",
    ],
    [
      "registering is refused with a very long reason",
      { [REGISTER]: invalid("invalid_client_metadata", "a".repeat(5000)) },
      `The server turned FES AI down: ${"a".repeat(200)}`,
    ],
    ["registering is refused with a web page", { [REGISTER]: page(400) }, "The server turned FES AI down (HTTP 400)."],
    ["registering answers with a web page", { [REGISTER]: page(200) }, NO_CLIENT],
    ["registering answers without a client ID", { [REGISTER]: json({}, 201) }, NO_CLIENT],
  ])("says why when %s", async (_label, network, message) => {
    const t = setup();
    const id = await addServer(t);
    serve(network);
    expect(await refusal(t, id)).toBe(message);
    expect(await openSignIns(t)).toEqual([]);
  });

  test.each<[string, Network, string]>([
    ["the server never answers", { [resource]: silent, [MCP]: silent }, MCP_DOWN],
    ["the sign-in server never answers", { [documents]: silent, [AUTH]: silent }, AUTH_DOWN],
    ["the last page it tries stops halfway", { [documents]: page(404), [openid]: stalled }, AUTH_DOWN],
    ["registering never answers", { [REGISTER]: silent }, AUTH_DOWN],
    [
      "registering moves, and nobody answers there",
      { [REGISTER]: slowMove(`${REGISTER}/`), [`${REGISTER}/`]: silent },
      AUTH_DOWN,
    ],
    ["the registration stops halfway", { [REGISTER]: stalled }, AUTH_DOWN],
  ])("gives up and says why when %s", async (_label, network, message) => {
    const t = setup();
    const id = await addServer(t);
    serve(network);
    vi.useFakeTimers();
    const told = refusal(t, id);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await told).toBe(message);
  });

  test("goes on when a page is down and another has the sign-in", async () => {
    const t = setup();
    const id = await addServer(t);
    serve({ [documents]: page(500), [openid]: json(SIGN_IN) });
    expect((await connect(t, id)).authorizationUrl).toContain(`${AUTH}/authorize?`);
    expect(await openSignIns(t)).toHaveLength(1);
  });

  test("says so on a plan without MCP servers", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
    vi.stubEnv("FES_GATE_CUSTOM_SERVERS", "on");
    const t = setup();
    expect(await refusal(t, await addServer(t))).toBe("Custom MCP servers are available on paid plans.");
  });

  test.each([
    ["FES_GATE_CONNECTED_APPS", "https://MCP.maintainx.com/mcp/?region=test", "Connected apps"],
    ["FES_GATE_CUSTOM_SERVERS", `${MCP}/mcp`, "Custom MCP servers"],
  ])("applies %s to the current OAuth endpoint before discovery", async (gate, url, label) => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
    vi.stubEnv(gate, "on");
    const t = setup();
    const id = await addServer(t);
    await t.run(async (ctx) => {
      const integrationId = await ctx.db.insert("integrations", {
        userId: "author", name: "Fixture Store app", enabled: true, status: "approved",
        mcpUrl: "https://listed.example.com/mcp", createdAt: 1, updatedAt: 1,
      });
      await ctx.db.patch(id, { url, integrationId });
    });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await refusal(t, id)).toBe(`${label} are available on paid plans.`);
    expect(fetch).not.toHaveBeenCalled();
    expect(await openSignIns(t)).toEqual([]);
  });

  test("says so when the server was deleted", async () => {
    const t = setup();
    const id = await addServer(t);
    await t.run((ctx) => ctx.db.delete(id));
    expect(await refusal(t, id)).toBe("That server doesn't exist anymore.");
  });
});

describe("pressing Connect on one of FES AI's own cards", () => {
  test.each([
    ["MaintainX", "https://mcp.maintainx.com/mcp"],
    ["FMX", "https://mcp.iris.gofmx.com/mcp/tools/mcp"],
  ])("names %s, not an address, when it or its sign-in can't be reached", async (name, url) => {
    const t = setup();
    const id = await addServer(t);
    await t.run((ctx) => ctx.db.patch(id, { url }));
    const { origin, pathname } = new URL(url);
    const unreachable = `Couldn't reach ${name}. Try again in a moment.`;

    serve({ [origin]: offline });
    expect(await refusal(t, id)).toBe(unreachable);

    serve({
      [origin]: page(404),
      [`${origin}/.well-known/oauth-protected-resource${pathname}`]: json({ authorization_servers: [AUTH] }),
      [AUTH]: offline,
      [documents]: offline,
    });
    expect(await refusal(t, id)).toBe(unreachable);
    expect((await t.run((ctx) => ctx.db.get(id)))?.lastError).toBe(unreachable);
  });
});

describe("coming back without a sign-in", () => {
  test.each<[string, Record<string, string>, string]>([
    ["it was declined", { error: "access_denied" }, "The sign-in was declined, so nothing was connected."],
    [
      "it was declined with a reason",
      { error: "access_denied", error_description: "Ask your admin to turn this on." },
      "Ask your admin to turn this on.",
    ],
    [
      "the server turned it down",
      { error: "invalid_scope" },
      "Try connecting again. The server turned this sign-in down (invalid_scope).",
    ],
    ["there is no answer in it", {}, "Try connecting again. The server didn't finish this sign-in."],
  ])("says why when %s", async (_label, answer, message) => {
    const t = setup();
    const { authorizationUrl } = await connect(t, await addServer(t));
    const state = new URL(authorizationUrl).searchParams.get("state")!;
    const back = await t.fetch(`/mcp/oauth/callback?${new URLSearchParams({ ...answer, state })}`);
    expect(await back.text()).toContain(message.replace("'", "&#39;"));
  });
});
