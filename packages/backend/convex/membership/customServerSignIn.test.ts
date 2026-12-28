/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { decryptSecret } from "../inference/crypto";
import { OAUTH_FLOW_TTL_MS } from "../mcpOAuthFlow";
import schema from "../schema";

/* Connecting a custom MCP server that uses OAuth. The provider sends the
   browser back to the callback, the callback hands the code to the app's
   /connectors/verify page, and the page finishes the sign-in as the person
   signed in there. The provider here is a fake. */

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
const CALLBACK = "https://deploy.example.com/mcp/oauth/callback";
const MCP_URL = "https://mcp.example.com/mcp";
const AUTH = "https://auth.example.com";
const TOKEN_URL = `${AUTH}/token`;
const STATE = "state-1";
const CLOSED =
  "This sign-in link was already used or has expired. Check the connection in Integrations.";
const UNCONFIRMED = "Nothing was connected. We couldn't confirm which service this sign-in came from.";

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

/** Bob and Alice share a workspace. Answers their seats. */
async function seatBoth(t: T): Promise<Record<"bob" | "alice", Id<"memberships">>> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = (userId: string, role: "owner" | "member") =>
      ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    return { bob: await seat("bob", "owner"), alice: await seat("alice", "member") };
  });
}

const endSeat = (t: T, seat: Id<"memberships">) =>
  t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));

const addServer = (t: T) =>
  t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: MCP_URL,
      enabled: true,
      authMode: "oauth",
      headers: [],
      createdAt: 1,
      updatedAt: 1,
    }),
  );

const openSignIn = (t: T, serverId: Id<"mcpServers">, state = STATE, returnsIssuer = false) =>
  t.mutation(internal.mcpOAuthFlow.beginOAuthFlow, {
    serverId,
    serverUrl: MCP_URL,
    state,
    codeVerifier: "verifier-1",
    redirectUri: CALLBACK,
    issuer: AUTH,
    returnsIssuer,
    clientId: state.replace("state", "client"),
    authorizationEndpoint: `${AUTH}/authorize`,
    tokenEndpoint: TOKEN_URL,
    resource: MCP_URL,
  });

/** Bob pressed Connect on his server and is at the provider. */
async function bobAtProvider(t: T, { returnsIssuer = false } = {}) {
  const seats = await seatBoth(t);
  const serverId = await addServer(t);
  await openSignIn(t, serverId, STATE, returnsIssuer);
  return { serverId, seats };
}

/** Answers the token endpoint and keeps what it was asked. */
function fakeProvider(
  answer: () => Response | Promise<Response> = () =>
    Response.json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 }),
) {
  const asked: { url: string; body: Record<string, string> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push({
        url: String(input),
        body: Object.fromEntries(new URLSearchParams(String(init?.body))),
      });
      return await answer();
    }),
  );
  return asked;
}

const fromProvider = (t: T, query: Record<string, string>) =>
  t.fetch(`/mcp/oauth/callback?${new URLSearchParams(query)}`);

const dataOf = (error: unknown) => (error instanceof ConvexError ? error.data : error);

/** The app's page finishes the sign-in with these values, as whoever is signed
 *  in there. */
const finish = (
  t: T,
  as: ReturnType<typeof person> | null,
  values: { state?: string; code?: string; iss?: string[] },
) =>
  (as ? t.withIdentity(as) : t)
    .action(api.mcpOAuthFlow.finishOAuth, { state: STATE, code: "code-1", iss: [], ...values })
    .catch(dataOf);

/** The provider sends the browser back, and the page it ends up on finishes
 *  the sign-in. */
async function comeBack(t: T, as: ReturnType<typeof person> | null, answer: Record<string, string> = {}) {
  const sentOn = await fromProvider(t, { state: STATE, code: "code-1", ...answer });
  const page = new URL(sentOn.headers.get("Location") ?? "about:blank");
  const values = new URLSearchParams(page.hash.slice(1));
  return await finish(t, as, {
    state: values.get("state") ?? "",
    code: values.get("code") ?? "",
    iss: values.getAll("iss"),
  });
}

const readServer = async (t: T, id: Id<"mcpServers">) => (await t.run((ctx) => ctx.db.get(id)))!;
const openSignIns = (t: T) => t.run((ctx) => ctx.db.query("mcpOAuthFlows").collect());

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("SITE_URL", `${APP}/`);
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the provider's redirect back", () => {
  test("goes on to the app's page with the code after the #, and stores nothing itself", async () => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    const before = await readServer(t, serverId);
    const asked = fakeProvider();

    const answer = await fromProvider(t, { state: STATE, code: "a+b/c=&d#e %", iss: AUTH });
    expect(answer.status).toBe(302);
    const page = new URL(answer.headers.get("Location")!);
    expect(page.origin + page.pathname + page.search).toBe(`${APP}/connectors/verify`);
    expect([...new URLSearchParams(page.hash.slice(1))]).toEqual([
      ["flow", "server"],
      ["state", STATE],
      ["code", "a+b/c=&d#e %"],
      ["iss", AUTH],
    ]);

    expect(asked).toEqual([]);
    expect(await readServer(t, serverId)).toEqual(before);
    expect(await openSignIns(t)).toHaveLength(1);
  });

  test.each([
    ["", {}],
    [", even with a code beside it", { code: "code-1" }],
  ])("says why when the provider refused%s, and goes nowhere", async (_label, extra) => {
    const t = setup();
    await bobAtProvider(t);
    const answer = await fromProvider(t, {
      state: STATE,
      error: "access_denied",
      error_description: "You said no.",
      ...extra,
    });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("Location")).toBeNull();
    expect(await answer.text()).toContain("You said no.");
  });

  test.each([
    ["the code", { state: STATE }, "Try connecting again. The server didn't finish this sign-in."],
    ["the state", { code: "code-1" }, CLOSED],
  ])("goes nowhere without %s", async (_label, query, message) => {
    const t = setup();
    await bobAtProvider(t);
    const answer = await fromProvider(t, query);
    expect(answer.headers.get("Location")).toBeNull();
    expect(await answer.text()).toContain(message);
  });
});

describe("finishing a sign-in", () => {
  test("connects the server for the person who started it", async () => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    const asked = fakeProvider();

    expect(await comeBack(t, BOB)).toEqual({ name: "Tracker" });
    expect(asked).toEqual([
      {
        url: TOKEN_URL,
        body: {
          grant_type: "authorization_code",
          code: "code-1",
          redirect_uri: CALLBACK,
          client_id: "client-1",
          code_verifier: "verifier-1",
          resource: MCP_URL,
        },
      },
    ]);
    const { oauth } = await readServer(t, serverId);
    expect(oauth?.connected).toBe(true);
    expect(await decryptSecret(oauth!.accessTokenCipher!)).toBe("access-1");
    expect(await decryptSecret(oauth!.refreshTokenCipher!)).toBe("refresh-1");
    expect(await openSignIns(t)).toEqual([]);
  });

  test("by someone else connects nothing and closes it", async () => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    const before = await readServer(t, serverId);
    const asked = fakeProvider();

    expect(await comeBack(t, ALICE)).toBe(
      "Someone else started this sign-in, so nothing was connected.",
    );
    expect(await comeBack(t, BOB)).toBe(CLOSED);
    expect(asked).toEqual([]);
    expect(await readServer(t, serverId)).toEqual(before);
    expect(await openSignIns(t)).toEqual([]);
  });

  test("signed out connects nothing", async () => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    const before = await readServer(t, serverId);
    const asked = fakeProvider();

    expect(await comeBack(t, null)).toMatchObject({ code: "NOT_SIGNED_IN" });
    expect(asked).toEqual([]);
    expect(await readServer(t, serverId)).toEqual(before);
  });

  test("works once", async () => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    const asked = fakeProvider();
    await comeBack(t, BOB, { code: "first" });
    const connected = await readServer(t, serverId);

    expect(await comeBack(t, BOB, { code: "second" })).toBe(CLOSED);
    expect(asked.map((request) => request.body.code)).toEqual(["first"]);
    expect(await readServer(t, serverId)).toEqual(connected);
  });

  test("opened again once it's connected, says to check the connection", async () => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    fakeProvider();
    await comeBack(t, BOB);
    const connected = await readServer(t, serverId);

    const page = await fromProvider(t, { state: STATE, code: "code-1" });
    expect(page.headers.get("Location")).toBeNull();
    const words = await page.text();
    expect(words).toContain("already used");
    expect(words).toContain("Check the connection in Integrations.");
    expect(words).not.toContain("Try connecting again");
    // Without this, a phone shows the page at a third of its size.
    expect(words).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(await readServer(t, serverId)).toEqual(connected);
  });

  test("after an hour is too late", async () => {
    const t = setup();
    await bobAtProvider(t);
    const asked = fakeProvider();
    await t.run(async (ctx) => {
      const [open] = await ctx.db.query("mcpOAuthFlows").collect();
      await ctx.db.patch(open._id, { createdAt: Date.now() - OAUTH_FLOW_TTL_MS - 1_000 });
    });

    expect(await comeBack(t, BOB)).toBe(CLOSED);
    expect(asked).toEqual([]);
  });

  test("that a newer Connect replaced stores nothing", async () => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    fakeProvider(async () => {
      await openSignIn(t, serverId, "state-2");
      return Response.json({ access_token: "access-1" });
    });

    expect(await comeBack(t, BOB)).toBe(CLOSED);
    expect((await readServer(t, serverId)).oauth).toBeUndefined();
    expect(await openSignIns(t)).toMatchObject([{ state: "state-2" }]);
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
  ])("%s by the server says so", async (_label, answer, message) => {
    const t = setup();
    const { serverId } = await bobAtProvider(t);
    fakeProvider(answer);

    expect(await comeBack(t, BOB)).toBe(message);
    expect((await readServer(t, serverId)).oauth).toBeUndefined();
  });
});

describe("signing in again on a server that works", () => {
  /** Bob is connected and has started a second sign-in. */
  async function bobAgain(t: T) {
    const { serverId } = await bobAtProvider(t);
    fakeProvider();
    await comeBack(t, BOB);
    await t.run((ctx) => ctx.db.patch(serverId, { lastError: "The server had a problem." }));
    const working = await readServer(t, serverId);
    await openSignIn(t, serverId, "state-2");
    return { serverId, working };
  }

  test("changes nothing while the new sign-in is open", async () => {
    const t = setup();
    const { serverId, working } = await bobAgain(t);
    expect(await readServer(t, serverId)).toEqual(working);
  });

  test("keeps the old sign-in when the new one is declined", async () => {
    const t = setup();
    const { serverId, working } = await bobAgain(t);
    await fromProvider(t, { state: "state-2", error: "access_denied" });
    expect(await readServer(t, serverId)).toEqual(working);
  });

  test("keeps the old sign-in when the server turns the new one down", async () => {
    const t = setup();
    const { serverId, working } = await bobAgain(t);
    fakeProvider(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
    await comeBack(t, BOB, { state: "state-2" });
    expect(await readServer(t, serverId)).toEqual(working);
  });

  test("uses the new sign-in once it is finished", async () => {
    const t = setup();
    const { serverId } = await bobAgain(t);
    const asked = fakeProvider(() => Response.json({ access_token: "access-2" }));

    expect(await comeBack(t, BOB, { state: "state-2" })).toEqual({ name: "Tracker" });
    expect(asked.map((request) => request.body.client_id)).toEqual(["client-2"]);
    const { oauth } = await readServer(t, serverId);
    expect(oauth).toMatchObject({ clientId: "client-2", connected: true });
    expect(oauth?.refreshTokenCipher).toBeUndefined();
    expect(await decryptSecret(oauth!.accessTokenCipher!)).toBe("access-2");
  });
});

test("a sign-in opened by the version before can still be finished", async () => {
  const t = setup();
  const { serverId } = await bobAtProvider(t);
  await t.run(async (ctx) => {
    const [{ _id, client }] = await ctx.db.query("mcpOAuthFlows").collect();
    await ctx.db.patch(_id, { client: undefined });
    await ctx.db.patch(serverId, { oauth: { ...client!, connected: false } });
  });
  fakeProvider();

  expect(await comeBack(t, BOB)).toEqual({ name: "Tracker" });
  expect((await readServer(t, serverId)).oauth).toMatchObject({ clientId: "client-1", connected: true });
});

test("a server that uses a key keeps it until a sign-in is finished", async () => {
  const t = setup();
  await seatBoth(t);
  const serverId = await addServer(t);
  const key = { authMode: "headers" as const, headers: [{ key: "X-Key", valueCipher: "saved" }] };
  await t.run((ctx) => ctx.db.patch(serverId, key));
  fakeProvider();

  await openSignIn(t, serverId);
  expect(await readServer(t, serverId)).toMatchObject(key);
  await comeBack(t, BOB);
  expect(await readServer(t, serverId)).toMatchObject({ authMode: "oauth", oauth: { connected: true } });
});

test("starting a sign-in clears why the last one couldn't start", async () => {
  const t = setup();
  await seatBoth(t);
  const serverId = await addServer(t);
  await t.run((ctx) => ctx.db.patch(serverId, { lastError: "Couldn't reach mcp.example.com." }));

  await openSignIn(t, serverId);
  expect((await readServer(t, serverId)).lastError).toBeUndefined();
});

test("disconnecting a server closes its open sign-in", async () => {
  const t = setup();
  const { serverId } = await bobAtProvider(t);
  const asked = fakeProvider();
  await t.withIdentity(BOB).mutation(api.mcpOAuthFlow.disconnectOAuth, { id: serverId });
  expect(await openSignIns(t)).toEqual([]);
  expect(await finish(t, BOB, {})).toBe(CLOSED);
  expect(asked).toEqual([]);
  expect((await readServer(t, serverId)).oauth?.connected).not.toBe(true);
});

test("removing a server closes its open sign-in", async () => {
  const t = setup();
  const { serverId } = await bobAtProvider(t);
  await t.withIdentity(BOB).mutation(api.mcpServers.removeServer, { id: serverId });
  expect(await openSignIns(t)).toEqual([]);
});

describe("which service a sign-in came from", () => {
  test.each([
    ["with another service's name", false, ["https://login.example.org"]],
    ["with its name and another", false, [AUTH, "https://login.example.org"]],
    ["with its name twice", false, [AUTH, AUTH]],
    ["without the name it promised", true, []],
  ])("is checked on the app's page as well: %s", async (_label, returnsIssuer, iss) => {
    const t = setup();
    const { serverId } = await bobAtProvider(t, { returnsIssuer });
    const before = await readServer(t, serverId);
    const asked = fakeProvider();

    expect(await finish(t, BOB, { iss })).toBe(UNCONFIRMED);
    expect(asked).toEqual([]);
    expect(await readServer(t, serverId)).toEqual(before);
    expect(await openSignIns(t)).toEqual([]);
  });

  test("goes with the answer from the callback to the page", async () => {
    const t = setup();
    await bobAtProvider(t, { returnsIssuer: true });
    fakeProvider();
    expect(await comeBack(t, BOB, { iss: AUTH })).toEqual({ name: "Tracker" });
  });
});

describe("a person whose access has ended", () => {
  test("while the code was being used is told so, and nothing is stored", async () => {
    const t = setup();
    const { serverId, seats } = await bobAtProvider(t);
    const before = await readServer(t, serverId);
    fakeProvider(async () => {
      await endSeat(t, seats.bob);
      return Response.json({ access_token: "access-1" });
    });

    expect(await comeBack(t, BOB)).toBe("Your FES AI access has ended.");
    expect(await readServer(t, serverId)).toEqual(before);
    expect(await openSignIns(t)).toEqual([]);
  });

  test("can't finish a sign-in", async () => {
    const t = setup();
    const { serverId, seats } = await bobAtProvider(t);
    const before = await readServer(t, serverId);
    const asked = fakeProvider();
    await endSeat(t, seats.bob);

    expect(await comeBack(t, BOB)).toMatchObject({ code: "NOT_A_MEMBER" });
    expect(asked).toEqual([]);
    expect(await readServer(t, serverId)).toEqual(before);
  });

  test("can't start one", async () => {
    const t = setup();
    const seats = await seatBoth(t);
    const serverId = await addServer(t);
    const before = await readServer(t, serverId);
    await endSeat(t, seats.bob);

    expect(await openSignIn(t, serverId).catch(dataOf)).toMatchObject({ code: "NOT_A_MEMBER" });
    expect(await readServer(t, serverId)).toEqual(before);
    expect(await openSignIns(t)).toEqual([]);
  });
});
