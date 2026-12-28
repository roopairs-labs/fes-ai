/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import { UNCONFIRMED_ANSWER } from "../inference/mcpOAuth";
import schema from "../schema";

/* The sign-in behind Console > integration form > Scan tools. It belongs to
   one person and one server, and finishes once, on the app's
   /connectors/verify page. The provider and the MCP server are fakes; every
   request they get is recorded. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const person = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});
const BOB = person("bob");
const ALICE = person("alice");
const APP = "https://app.example.com";
const MCP_URL = "https://mcp.example.com/mcp";
const OTHER_URL = "https://other.example.org/mcp";
const SIGN_IN_SERVER = "https://auth.example.com";
const TOKEN_ENDPOINT = `${SIGN_IN_SERVER}/token`;
const CONNECTED = "Connected to mcp.example.com!";
const EXPIRED = "This sign-in link has expired. Try connecting again.";
const HOUR = 60 * 60 * 1000;

/** The same sentence with its apostrophe escaped for the page. */
const UNCONFIRMED_ON_PAGE = UNCONFIRMED_ANSWER.replace("'", "&#39;");

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;
type Sent = { url: string; authorization: string | null; key: string | null; body: string };

let sent: Sent[];
/** How the provider answers a code. */
let answerCode: (code: string | null) => Response | Promise<Response>;

/** Bob and Alice share a workspace. Answers Bob's seat. */
async function seatBob(t: T): Promise<Id<"memberships">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme Kitchens",
      ownerUserId: "olivia",
      createdAt: now,
      kind: "company",
    });
    const seat = (userId: string) =>
      ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role: "member",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    await seat("alice");
    return await seat("bob");
  });
}

const endSeat = (t: T, seat: Id<"memberships">) =>
  t.run(async (ctx) => await ctx.db.patch(seat, { status: "removed" }));

const begin = (t: T, returnsIssuer = false, state = "state-1") =>
  t.mutation(internal.integrationScan.beginScanFlow, {
    userId: "bob",
    url: MCP_URL,
    state,
    codeVerifier: "verifier",
    redirectUri: "https://example.convex.site/mcp/oauth/scan-callback",
    issuer: SIGN_IN_SERVER,
    returnsIssuer,
    clientId: "client-1",
    tokenEndpoint: TOKEN_ENDPOINT,
  });

const fromProvider = (t: T, query: Record<string, string>) =>
  t.fetch(`/mcp/oauth/scan-callback?${new URLSearchParams({ state: "state-1", ...query })}`);

const dataOf = (error: unknown) => (error instanceof ConvexError ? error.data : error);

/** The app's page finishes the sign-in with these values, as whoever is signed
 *  in there. Answers what that person is told. */
const finish = (
  t: T,
  as: ReturnType<typeof person> | null,
  values: { state?: string; code?: string; iss?: string[] } = {},
) =>
  (as ? t.withIdentity(as) : t)
    .action(api.integrationScan.finishScanSignIn, { state: "state-1", code: "bob", iss: [], ...values })
    .then(({ name }) => `Connected to ${name}!`, dataOf);

/** The provider sends the browser back, and the app's page finishes the
 *  sign-in if it gets that far. Answers what the person is told. */
async function comeBack(
  t: T,
  query: Record<string, string>,
  as: ReturnType<typeof person> | null = BOB,
) {
  const answer = await fromProvider(t, query);
  const page = answer.headers.get("Location");
  if (!page) return await answer.text();
  const passedOn = new URLSearchParams(new URL(page).hash.slice(1));
  return await finish(t, as, {
    state: passedOn.get("state")!,
    code: passedOn.get("code")!,
    iss: passedOn.getAll("iss"),
  });
}

const TYPED = [
  { key: "X-Api-Key", value: "typed" },
  { key: "Authorization", value: "Bearer typed" },
];
const scan = (
  t: T,
  url: string,
  scanFlowId?: Id<"integrationScanFlows">,
  headers?: { key: string; value: string }[],
) => t.withIdentity(BOB).action(api.integrations.scanTools, { url, scanFlowId, headers });

const flowOf = (t: T, id: Id<"integrationScanFlows">) => t.run(async (ctx) => await ctx.db.get(id));

/** What the console is told while it waits for the sign-in. */
const consoleSees = (t: T, id: Id<"integrationScanFlows">) =>
  t.withIdentity(BOB).query(api.integrationScan.getScanFlow, { id });

beforeEach(() => {
  sent = [];
  answerCode = (code) =>
    Response.json({ access_token: `token-for-${code}`, token_type: "Bearer", expires_in: 3600 });
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("SITE_URL", `${APP}/`);
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? "{}");
    sent.push({ url, authorization: headers.get("authorization"), key: headers.get("x-api-key"), body });
    if (url === TOKEN_ENDPOINT) return await answerCode(new URLSearchParams(body).get("code"));
    const call = JSON.parse(body) as { method: string; id?: number };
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
    expect(await comeBack(t, { code: "bob" })).toBe(CONNECTED);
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

  test("goes to the server without any typed headers", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await comeBack(t, { code: "bob" });
    expect(await scan(t, MCP_URL, id, TYPED)).toMatchObject({ ok: true });
    const asked = sent.filter((r) => r.url === MCP_URL);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((r) => r.key === null && r.authorization === "Bearer token-for-bob")).toBe(true);
  });

  test("isn't needed when the headers are typed", async () => {
    const t = setup();
    await seatBob(t);
    expect(await scan(t, MCP_URL, undefined, TYPED)).toMatchObject({ ok: true });
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((r) => r.key === "typed" && r.authorization === "Bearer typed")).toBe(true);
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

  test("works for an hour, then asks for a new one", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await comeBack(t, { code: "bob" });
    await t.run(async (ctx) => await ctx.db.patch(id, { createdAt: Date.now() - HOUR - 1_000 }));
    sent = [];
    expect(await scan(t, MCP_URL, id)).toEqual({
      ok: false,
      tools: [],
      error: "That sign-in has expired. Connect again.",
    });
    expect(sent).toEqual([]);
  });

  test("isn't kept after that hour", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      await seatBob(t);
      const id = await begin(t);
      await comeBack(t, { code: "bob" });
      vi.advanceTimersByTime(HOUR - 1_000);
      await t.finishInProgressScheduledFunctions();
      expect(await flowOf(t, id)).toMatchObject({ status: "connected" });
      vi.advanceTimersByTime(1_000);
      await t.finishInProgressScheduledFunctions();
      expect(await flowOf(t, id)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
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
    const declined = "The sign-in was declined, so nothing was connected.";
    expect(await comeBack(t, { error: "access_denied" })).toContain(declined);
    expect(await flowOf(t, id)).toMatchObject({ status: "failed", error: declined });
  });

  test("a sign-in the provider couldn't do names its answer", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    const reason = "Try connecting again. The server turned this sign-in down (invalid_scope).";
    expect(await comeBack(t, { error: "invalid_scope" })).toContain(reason);
    expect(await flowOf(t, id)).toMatchObject({ status: "failed", error: reason });
  });

  test("finishes when the answer names the server the person was sent to", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t, true);
    expect(await comeBack(t, { code: "bob", iss: SIGN_IN_SERVER })).toBe(CONNECTED);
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
    answerCode = async () => {
      await endSeat(t, seat);
      return Response.json({ access_token: "token-for-bob" });
    };
    expect(await comeBack(t, { code: "bob" })).toBe("Your FES AI access has ended.");
    expect(await flowOf(t, id)).toBeNull();
  });

  test("can't be started once the person may no longer use FES AI", async () => {
    const t = setup();
    const seat = await seatBob(t);
    await endSeat(t, seat);
    await expect(begin(t)).rejects.toMatchObject({ data: { code: "NOT_A_MEMBER" } });
    expect(await t.run(async (ctx) => await ctx.db.query("integrationScanFlows").collect())).toEqual([]);
  });
});

describe("the provider's redirect back from a scan", () => {
  test("goes on to the app's page with the code after the #, and stores nothing itself", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    const before = await flowOf(t, id);

    const answer = await fromProvider(t, { code: "a+b/c=&d#e %", iss: SIGN_IN_SERVER });
    expect(answer.status).toBe(302);
    const page = new URL(answer.headers.get("Location")!);
    expect(page.origin + page.pathname + page.search).toBe(`${APP}/connectors/verify`);
    expect([...new URLSearchParams(page.hash.slice(1))]).toEqual([
      ["flow", "scan"],
      ["state", "state-1"],
      ["code", "a+b/c=&d#e %"],
      ["iss", SIGN_IN_SERVER],
    ]);
    expect(sent).toEqual([]);
    expect(await flowOf(t, id)).toEqual(before);
  });

  test("goes nowhere when the provider refused, even with a code beside it", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    const answer = await fromProvider(t, { code: "bob", error: "access_denied", error_description: "You said no." });
    expect(answer.headers.get("Location")).toBeNull();
    expect(await answer.text()).toContain("You said no.");
    expect(await consoleSees(t, id)).toEqual({ status: "failed", error: "You said no." });
  });

  test("goes nowhere without a code", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    const answer = await fromProvider(t, {});
    expect(answer.headers.get("Location")).toBeNull();
    const reason = "Try connecting again. The server didn't finish this sign-in.";
    expect(await answer.text()).toContain("didn&#39;t finish this sign-in.");
    expect(await consoleSees(t, id)).toEqual({ status: "failed", error: reason });
  });
});

describe("finishing a scan's sign-in", () => {
  test("exchanges the code it was started for", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await comeBack(t, { code: "bob" });
    expect(sent.map(({ url, body }) => ({ url, body: Object.fromEntries(new URLSearchParams(body)) }))).toEqual([
      {
        url: TOKEN_ENDPOINT,
        body: {
          grant_type: "authorization_code",
          code: "bob",
          redirect_uri: "https://example.convex.site/mcp/oauth/scan-callback",
          client_id: "client-1",
          code_verifier: "verifier",
        },
      },
    ]);
    expect(await consoleSees(t, id)).toEqual({ status: "connected", error: undefined });
  });

  test("sends the client secret when the server gave us one", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    const clientSecretCipher = await encryptSecret("secret-1");
    await t.run(async (ctx) => await ctx.db.patch(id, { clientSecretCipher }));

    expect(await comeBack(t, { code: "bob" })).toBe(CONNECTED);
    expect(sent).toMatchObject([{ url: TOKEN_ENDPOINT, authorization: `Basic ${btoa("client-1:secret-1")}` }]);
  });

  test("by someone else stores nothing, closes it, and tells the console why", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);

    expect(await comeBack(t, { code: "alice" }, ALICE)).toBe(
      "Someone else started this sign-in, so nothing was connected.",
    );
    expect(await consoleSees(t, id)).toEqual({
      status: "failed",
      error:
        "Nothing was connected. This sign-in came back to a different FES AI account. Check who's signed in to FES AI in this browser, then connect again.",
    });
    expect(await comeBack(t, { code: "bob" })).toContain(EXPIRED);
    expect(sent).toEqual([]);
    expect((await flowOf(t, id))?.accessTokenCipher).toBeUndefined();
  });

  test("signed out stores nothing", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    const before = await flowOf(t, id);

    expect(await comeBack(t, { code: "bob" }, null)).toMatchObject({ code: "NOT_SIGNED_IN" });
    expect(sent).toEqual([]);
    expect(await flowOf(t, id)).toEqual(before);
  });

  test("after an hour is too late", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await t.run(async (ctx) => await ctx.db.patch(id, { createdAt: Date.now() - HOUR - 1_000 }));

    expect(await (await fromProvider(t, { code: "bob" })).text()).toContain(EXPIRED);
    expect(await finish(t, BOB)).toBe(EXPIRED);
    expect(sent).toEqual([]);
  });

  test("that a newer scan replaced stores nothing", async () => {
    const t = setup();
    await seatBob(t);
    await begin(t);
    answerCode = async () => {
      await begin(t, false, "state-2");
      return Response.json({ access_token: "token-for-bob" });
    };

    expect(await comeBack(t, { code: "bob" })).toBe(EXPIRED);
    const open = await t.run(async (ctx) => await ctx.db.query("integrationScanFlows").collect());
    expect(open).toMatchObject([{ state: "state-2", status: "pending" }]);
  });

  test.each([
    [
      "turned down",
      () => Response.json({ error: "invalid_grant" }, { status: 400 }),
      "Try connecting again. The server turned this sign-in down (invalid_grant).",
    ],
    [
      "left unanswered",
      () => new Response("Bad gateway", { status: 502 }),
      "Try connecting again. The server didn't finish this sign-in.",
    ],
  ])("%s by the server says so, on the page and in the console", async (_label, answer, message) => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    answerCode = answer;

    expect(await comeBack(t, { code: "bob" })).toBe(message);
    expect(await consoleSees(t, id)).toEqual({ status: "failed", error: message });
  });

  test("that breaks on our side doesn't leave the console waiting", async () => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t);
    await t.run(async (ctx) => await ctx.db.patch(id, { clientSecretCipher: "not a cipher" }));

    await comeBack(t, { code: "bob" });
    expect(sent).toEqual([]);
    expect(await consoleSees(t, id)).toEqual({
      status: "failed",
      error: "Try connecting again. Something went wrong while finishing this sign-in.",
    });
  });

  test.each([
    ["with another service's name", false, ["https://login.example.org"]],
    ["with its name and another", false, [SIGN_IN_SERVER, "https://login.example.org"]],
    ["with its name twice", false, [SIGN_IN_SERVER, SIGN_IN_SERVER]],
    ["without the name it promised", true, []],
  ])("checks which service it came from on the app's page as well: %s", async (_label, returnsIssuer, iss) => {
    const t = setup();
    await seatBob(t);
    const id = await begin(t, returnsIssuer);

    expect(await finish(t, BOB, { iss })).toBe(UNCONFIRMED_ANSWER);
    expect(sent).toEqual([]);
    expect(await consoleSees(t, id)).toEqual({ status: "failed", error: UNCONFIRMED_ANSWER });
    expect(await finish(t, BOB, { iss: [SIGN_IN_SERVER] })).toBe(EXPIRED);
  });

  test("isn't open to a person whose access has ended", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const id = await begin(t);
    await endSeat(t, seat);

    expect(await comeBack(t, { code: "bob" })).toMatchObject({ code: "NOT_A_MEMBER" });
    expect(sent).toEqual([]);
    expect((await flowOf(t, id))?.accessTokenCipher).toBeUndefined();
  });
});
