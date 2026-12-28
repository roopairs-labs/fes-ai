/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { UNCONFIRMED_ANSWER } from "../inference/mcpOAuth";
import schema from "../schema";

/* Connecting a custom MCP server that uses OAuth, from Connect to the answer.
   A sign-in belongs to the server it was started for, and finishes only with
   an answer from the sign-in server the person was sent to. Both servers are
   fakes; every request they get is recorded. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const MCP_URL = "https://mcp.example.com/mcp";
const AUTH = "https://auth.example.com";
const ELSEWHERE = "https://login.example.org";
const CLOSED =
  "This sign-in link was already used or has expired. Check the connection in Integrations.";
const UNCONFIRMED = UNCONFIRMED_ANSWER.replace("'", "&#39;");

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

/** What the two servers say about themselves. */
let says: { resource: string; issuer: string; returnsIssuer: boolean };
/** Every request they got, without the reads of their documents. */
let asked: { url: string; body: string }[];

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
      url: MCP_URL,
      enabled: true,
      authMode: "oauth",
      headers: [],
      createdAt: 1,
      updatedAt: 1,
    });
  });
}

/** Bob presses Connect. Answers the `state` his sign-in carries. */
async function connect(t: T, id: Id<"mcpServers">) {
  const { authorizationUrl } = await t
    .withIdentity(BOB)
    .action(api.mcpOAuthFlow.startOAuth, { id });
  asked = [];
  return new URL(authorizationUrl).searchParams.get("state")!;
}

async function atProvider(t: T) {
  const id = await addServer(t);
  return { id, state: await connect(t, id) };
}

/** The browser comes back with these values, and the app's page finishes the
 *  sign-in if it gets that far. Answers what Bob is told. */
async function comeBack(t: T, state: string, ...values: [name: string, value: string][]) {
  const answer = await t.fetch(
    `/mcp/oauth/callback?${new URLSearchParams([["state", state], ...values])}`,
  );
  const page = answer.headers.get("Location");
  if (!page) return await answer.text();
  const passedOn = new URLSearchParams(new URL(page).hash.slice(1));
  const { name } = await t.withIdentity(BOB).action(api.mcpOAuthFlow.finishOAuth, {
    state: passedOn.get("state")!,
    code: passedOn.get("code")!,
    iss: passedOn.getAll("iss"),
  });
  return `Connected to ${name}!`;
}

const isConnected = async (t: T, id: Id<"mcpServers">) =>
  (await t.run((ctx) => ctx.db.get(id)))?.oauth?.connected ?? false;
const openSignIns = (t: T) => t.run((ctx) => ctx.db.query("mcpOAuthFlows").collect());

beforeEach(() => {
  says = { resource: MCP_URL, issuer: AUTH, returnsIssuer: true };
  asked = [];
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("CONVEX_SITE_URL", "https://deploy.example.com");
  vi.stubEnv("SITE_URL", "https://app.example.com");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://mcp.example.com/.well-known/oauth-protected-resource/mcp") {
      return Response.json({ resource: says.resource, authorization_servers: [AUTH] });
    }
    if (url === `${AUTH}/.well-known/oauth-authorization-server`) {
      return Response.json({
        issuer: says.issuer,
        authorization_endpoint: `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        registration_endpoint: `${AUTH}/register`,
        ...(says.returnsIssuer ? { authorization_response_iss_parameter_supported: true } : {}),
      });
    }
    if (url.includes("/.well-known/")) return new Response("not found", { status: 404 });
    asked.push({ url, body: String(init?.body) });
    if (url === `${AUTH}/register`) return Response.json({ client_id: "client-1" }, { status: 201 });
    return Response.json({ access_token: "access-1", expires_in: 3600 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("pressing Connect", () => {
  test("notes the sign-in server the person is sent to", async () => {
    const t = setup();
    await atProvider(t);
    expect(await openSignIns(t)).toMatchObject([{ issuer: AUTH, returnsIssuer: true }]);
  });

  test.each([
    [
      "an address other than the server's",
      { resource: "https://api.example.org/mcp" },
      "Check the server URL. This server's sign-in details are for a different address.",
    ],
    [
      "another sign-in server",
      { issuer: ELSEWHERE },
      "OAuth won't work with this server. Its sign-in details don't match its address.",
    ],
  ])("goes nowhere when its documents are about %s", async (_label, told, message) => {
    const t = setup();
    says = { ...says, ...told };
    const id = await addServer(t);
    const error = await t
      .withIdentity(BOB)
      .action(api.mcpOAuthFlow.startOAuth, { id })
      .catch((thrown: unknown) => (thrown instanceof ConvexError ? thrown.data : thrown));
    expect(error).toBe(message);
    expect(asked).toEqual([]);
    expect(await openSignIns(t)).toEqual([]);
  });
});

describe("coming back from the sign-in", () => {
  test("connects when the answer names the server the person was sent to", async () => {
    const t = setup();
    const { id, state } = await atProvider(t);
    expect(await comeBack(t, state, ["code", "code-1"], ["iss", AUTH])).toContain(
      "Connected to Tracker!",
    );
    expect(asked).toMatchObject([{ url: `${AUTH}/token` }]);
    expect(await isConnected(t, id)).toBe(true);
  });

  test("connects without a name when the server never promised one", async () => {
    const t = setup();
    says.returnsIssuer = false;
    const { id, state } = await atProvider(t);
    expect(await comeBack(t, state, ["code", "code-1"])).toContain("Connected to Tracker!");
    expect(await isConnected(t, id)).toBe(true);
  });

  const other: [string, string] = ["iss", ELSEWHERE];
  const right: [string, string] = ["iss", AUTH];
  test.each<[string, boolean, [string, string][]]>([
    ["names another server", true, [other]],
    ["names another server that wasn't expected to say", false, [other]],
    ["leaves out the name it always sends", true, []],
    ["names two servers, the right one first", true, [right, other]],
    ["names two servers, the right one last", false, [other, right]],
  ])("sends the code nowhere when the answer %s", async (_label, returnsIssuer, names) => {
    const t = setup();
    says.returnsIssuer = returnsIssuer;
    const { id, state } = await atProvider(t);
    expect(await comeBack(t, state, ["code", "code-1"], ...names)).toContain(UNCONFIRMED);
    expect(asked).toEqual([]);
    expect(await isConnected(t, id)).toBe(false);

    // The sign-in is closed: the same link can't be tried again with another name.
    expect(await openSignIns(t)).toEqual([]);
    expect(await comeBack(t, state, ["code", "code-1"], right)).toContain(CLOSED);
    expect(asked).toEqual([]);

    // Connecting again works.
    const again = await connect(t, id);
    await comeBack(t, again, ["code", "code-2"], right);
    expect(await isConnected(t, id)).toBe(true);
  });

  test("shows a refusal from the server the person was sent to", async () => {
    const t = setup();
    const { id, state } = await atProvider(t);
    const page = await comeBack(t, state, ["error", "access_denied"], ["error_description", "You said no."], right);
    expect(page).toContain("You said no.");
    expect(await isConnected(t, id)).toBe(false);
  });

  test.each<[string, string | null, [string, string][], string]>([
    ["another server", null, [other], UNCONFIRMED],
    ["a sign-in nobody started", "state-unknown", [], CLOSED],
  ])("doesn't show a refusal from %s", async (_label, unknown, names, message) => {
    const t = setup();
    const { state } = await atProvider(t);
    const page = await comeBack(t, unknown ?? state, ["error", "Call us"], ["error_description", "Call us"], ...names);
    expect(page).toContain(message);
    expect(page).not.toContain("Call us");
  });

  test("has to start again when it began before servers were noted", async () => {
    const t = setup();
    const { id, state } = await atProvider(t);
    await t.run(async (ctx) => {
      const [open] = await ctx.db.query("mcpOAuthFlows").collect();
      await ctx.db.patch(open._id, { issuer: undefined, returnsIssuer: undefined });
    });
    expect(await comeBack(t, state, ["code", "code-1"], right)).toContain(UNCONFIRMED);
    expect(asked).toEqual([]);
    expect(await isConnected(t, id)).toBe(false);
  });
});
