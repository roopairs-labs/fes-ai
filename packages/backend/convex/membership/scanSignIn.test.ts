/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { UNCONFIRMED_ANSWER } from "../inference/mcpOAuth";
import schema from "../schema";

/* The sign-in behind Console > integration form > Scan tools. It belongs to
   one server and finishes once. The provider and the MCP server are fakes;
   every request they get is recorded. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const MCP_URL = "https://mcp.example.com/mcp";
const OTHER_URL = "https://other.example.org/mcp";
const SIGN_IN_SERVER = "https://auth.example.com";
const TOKEN_ENDPOINT = `${SIGN_IN_SERVER}/token`;

/** The same sentence with its apostrophe escaped for the page. */
const UNCONFIRMED_ON_PAGE = UNCONFIRMED_ANSWER.replace("'", "&#39;");

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;
type Sent = { url: string; authorization: string | null };

let sent: Sent[];

async function seatBob(t: T): Promise<Id<"memberships">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme Kitchens",
      ownerUserId: "olivia",
      createdAt: now,
      kind: "company",
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

const begin = (t: T, returnsIssuer = false) =>
  t.mutation(internal.integrationScan.beginScanFlow, {
    userId: "bob",
    url: MCP_URL,
    state: "state-1",
    codeVerifier: "verifier",
    redirectUri: "https://example.convex.site/mcp/oauth/scan-callback",
    issuer: SIGN_IN_SERVER,
    returnsIssuer,
    clientId: "client-1",
    tokenEndpoint: TOKEN_ENDPOINT,
  });

/** The provider sends the browser back; answers what the page says. */
async function comeBack(t: T, query: Record<string, string>) {
  const res = await t.fetch(`/mcp/oauth/scan-callback?${new URLSearchParams({ state: "state-1", ...query })}`);
  return await res.text();
}

const scan = (t: T, url: string, scanFlowId: Id<"integrationScanFlows">) =>
  t.withIdentity(BOB).action(api.integrations.scanTools, { url, scanFlowId });

const flowOf = (t: T, id: Id<"integrationScanFlows">) => t.run(async (ctx) => await ctx.db.get(id));

beforeEach(() => {
  sent = [];
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    sent.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    if (url === TOKEN_ENDPOINT) {
      const code = new URLSearchParams(String(init?.body)).get("code");
      return Response.json({ access_token: `token-for-${code}`, token_type: "Bearer", expires_in: 3600 });
    }
    const call = JSON.parse(String(init?.body ?? "{}")) as { method: string; id?: number };
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: call.id, result });
    if (call.method === "initialize") return reply({});
    if (call.method === "tools/list") return reply({ tools: [{ name: "list_orders" }] });
    return new Response(null, { status: 202 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the tool scan's sign-in", () => {
  test("is used to list the tools of the server it was made for", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    expect(await comeBack(t, { code: "bob" })).toContain("Connected!");
    expect(await scan(t, MCP_URL, id)).toMatchObject({ ok: true, tools: [{ name: "list_orders" }] });
    expect(sent.filter((r) => r.url === MCP_URL).every((r) => r.authorization === "Bearer token-for-bob")).toBe(true);
  });

  test("a different address asks for a new sign-in", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await comeBack(t, { code: "bob" });
    expect(await scan(t, OTHER_URL, id)).toEqual({
      ok: false,
      tools: [],
      error: "That sign-in was for a different server. Connect again.",
    });
    expect(sent.filter((r) => r.url === OTHER_URL)).toEqual([]);
  });

  test("finishes once", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await comeBack(t, { code: "first" });
    const stored = await flowOf(t, id);
    expect(await comeBack(t, { code: "second" })).toContain("This sign-in link has expired.");
    expect(await flowOf(t, id)).toEqual(stored);
  });

  test("two answers at once store only the first", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    const complete = (accessTokenCipher: string) =>
      t.mutation(internal.integrationScan.completeScanFlow, { flowId: id, accessTokenCipher });
    expect(await complete("first")).toBe("stored");
    expect(await complete("second")).toBe("stale");
    expect((await flowOf(t, id))?.accessTokenCipher).toBe("first");
  });

  test("a late error doesn't undo a finished sign-in", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await comeBack(t, { code: "bob" });
    const stored = await flowOf(t, id);
    await comeBack(t, { error: "access_denied" });
    expect(await flowOf(t, id)).toEqual(stored);
  });

  test("a sign-in the provider refused says why", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    expect(await comeBack(t, { error: "access_denied" })).toContain("access_denied");
    expect(await flowOf(t, id)).toMatchObject({ status: "failed", error: "access_denied" });
  });

  test("finishes when the answer names the server the person was sent to", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t, true);
    expect(await comeBack(t, { code: "bob", iss: SIGN_IN_SERVER })).toContain("Connected!");
    expect(await flowOf(t, id)).toMatchObject({ status: "connected" });
  });

  test.each([
    ["another server", { code: "bob", iss: "https://login.example.org" }],
    ["no server, when it always should", { code: "bob" }],
    ["another server in a refusal", { error: "Call us", iss: "https://login.example.org" }],
  ])("stops when the answer names %s", async (_label, answer) => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t, true);
    const page = await comeBack(t, answer);
    expect(page).toContain(UNCONFIRMED_ON_PAGE);
    expect(page).not.toContain("Call us");
    expect(sent).toEqual([]);
    expect(await flowOf(t, id)).toMatchObject({ status: "failed", error: UNCONFIRMED_ANSWER });
    expect(await comeBack(t, { code: "bob", iss: SIGN_IN_SERVER })).toContain("This sign-in link has expired.");
  });

  test("stores nothing once the person may no longer use FES AI", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const id = await begin(t);
    await t.run(async (ctx) => await ctx.db.patch(seat, { status: "removed" }));
    expect(await comeBack(t, { code: "bob" })).toContain("Your FES AI access has ended.");
    expect(await flowOf(t, id)).toBeNull();
  });

  test("can't be started once the person may no longer use FES AI", async () => {
    const t = setup();
    const seat = await seatBob(t);
    await t.run(async (ctx) => await ctx.db.patch(seat, { status: "removed" }));
    await expect(begin(t)).rejects.toMatchObject({ data: { code: "NOT_A_MEMBER" } });
    expect(await t.run(async (ctx) => await ctx.db.query("integrationScanFlows").collect())).toEqual([]);
  });
});
