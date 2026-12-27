/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

// With Composio's identity check on, a sign-in at a provider comes back to
// the app's page. An app that takes a pasted key has no provider to send the
// person to, so it comes back to our callback, which hands it to the same
// page. `fetch` is a fake Composio that remembers its accounts.

const modules = import.meta.glob("/convex/**/*.ts");
const person = (name: string) => ({
  subject: `user_${name}`,
  issuer: "https://test",
  tokenIdentifier: `https://test|user_${name}`,
});
const alice = person("alice");
const mallory = person("mallory");
const APP = "https://app.example.com";

const NOT_FINISHED = "The sign-in didn't finish. Try connecting again.";
const NO_MATCH = "This connect link doesn't match a pending connection.";
const SOMEONE_ELSE = "Someone else started this connection, so nothing was connected.";
const UNCONFIRMED =
  "We couldn't confirm who signed in, so nothing was connected. Ask your workspace admin for help.";
const ACCESS_ENDED = "Your FES AI access has ended, so this connection wasn't finished.";
const STALE = "This connection changed while you were signing in. Try connecting again.";

type Account = { user: string; toolkit: string; status: string; authScheme?: string };
/** The accounts Composio holds, by id. */
let held: Map<string, Account>;
/** Session -> the person it was made for. */
let sessions: string[];
let asked: string[];
let down: boolean;

function fakeComposio(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = new URL(String(input));
  const path = url.pathname.replace("/api/v3.1", "");
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as { user_id?: string; toolkit?: string }) : {};
  const json = (answer: unknown, status = 200) => new Response(JSON.stringify(answer), { status });
  asked.push(`${method} ${path}`);

  if (path === "/tool_router/session") {
    sessions.push(body.user_id!);
    const id = `trs_${sessions.length}`;
    return json({ session_id: id, mcp: { url: `https://backend.composio.dev/tool_router/${id}/mcp` } });
  }
  if (path.endsWith("/link")) {
    const id = `ca_${held.size + 1}`;
    const user = sessions[Number(path.split("/")[3]!.replace("trs_", "")) - 1]!;
    held.set(id, { user, toolkit: body.toolkit!, status: "INITIATED", authScheme: "API_KEY" });
    return json({ redirect_url: `https://connect.composio.dev/link/${id}`, connected_account_id: id });
  }
  if (!path.startsWith("/connected_accounts")) return json({ items: [] });
  if (method === "GET" && down) return json({ error: { message: "upstream connect error" } }, 503);

  const id = url.searchParams.get("connected_account_ids") ?? path.split("/")[2]!;
  const account = held.get(id);
  if (method === "DELETE") return held.delete(id) ? json({ success: true }) : json({}, 404);
  if (path === "/connected_accounts") {
    const listed =
      account?.status === url.searchParams.get("statuses") &&
      account?.user === url.searchParams.get("user_ids") &&
      account?.toolkit === url.searchParams.get("toolkit_slugs");
    return json({ items: listed ? [{ id, is_disabled: false }] : [] });
  }
  if (!account) return json({}, 404);
  const { toolkit, status, authScheme } = account;
  return json({ id, status, toolkit: { slug: toolkit }, state: { authScheme, val: {} } });
}

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.runAllTimers());

/** Nobody does anything for 41 minutes, and the clean-up job runs. */
async function leaveIt(t: T) {
  vi.advanceTimersByTime(41 * 60 * 1000);
  await t.mutation(internal.connectors.rows.sweepCleanup, {});
  await settle(t);
}

async function install(t: T, serverId: Id<"mcpServers">) {
  const row = (await t.run((ctx) => ctx.db.get(serverId)))!;
  return row.composio as Extract<Doc<"mcpServers">["composio"], { status: string }>;
}

type SignIn = { serverId: Id<"mcpServers">; attempt: string; account: string };

async function started(t: T, serverId: Id<"mcpServers">): Promise<SignIn> {
  const { id, connectedAccountId } = (await install(t, serverId)).attempt!;
  return { serverId, attempt: id, account: connectedAccountId };
}

/** Alice presses Connect: Composio's window opens. */
async function pressConnect(t: T, toolkit = "twilio") {
  const { serverId } = await t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit });
  return await started(t, serverId);
}

/** Composio takes the key and sends the window back to our callback. */
async function comeBack(t: T, signIn: SignIn, answer: Record<string, string> = {}) {
  held.get(signIn.account)!.status = "ACTIVE";
  return await returnTo(t, signIn, answer);
}

function returnTo(t: T, { serverId, attempt, account }: SignIn, answer: Record<string, string> = {}) {
  const query = new URLSearchParams({
    server: serverId,
    attempt,
    status: "success",
    connected_account_id: account,
    ...answer,
  });
  return t.fetch(`/composio/oauth/callback?${query}`);
}

/** The app's page finishes what its address carries, for whoever is signed in. */
async function finishOnPage(t: T, answer: Response, who: typeof alice) {
  const values = new URLSearchParams(new URL(answer.headers.get("Location")!).hash.slice(1));
  return await t.withIdentity(who).action(api.connectors.finish.finishConnection, {
    serverId: values.get("server")!,
    attemptId: values.get("attempt")!,
  });
}

/** Gives Alice a seat in invite-only mode. The answer ends it again. */
async function seatAlice(t: T) {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  const seat = await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme Kitchens",
      ownerUserId: "olivia",
      createdAt: now,
      kind: "company",
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId: alice.subject,
      email: "alice@acme.test",
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
  return () => t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));
}

beforeEach(() => {
  held = new Map();
  sessions = [];
  asked = [];
  down = false;
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
  vi.stubEnv("CONVEX_SITE_URL", "https://fes-test.convex.site");
  vi.stubEnv("SITE_URL", APP);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => fakeComposio(input, init)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("coming back with a pasted key", () => {
  test("goes on to the app's page under a new id and connects nothing itself", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    const before = await install(t, signIn.serverId);
    asked = [];

    const answer = await comeBack(t, signIn);

    expect(answer.status).toBe(302);
    const page = new URL(answer.headers.get("Location")!);
    expect(page.origin + page.pathname + page.search).toBe(`${APP}/connectors/verify`);
    const { attempt, ...rest } = Object.fromEntries(new URLSearchParams(page.hash.slice(1)));
    expect(rest).toEqual({ flow: "connector", server: signIn.serverId });
    expect(attempt).toMatch(/^page_[0-9a-f]{48}$/);
    expect(attempt).not.toBe(signIn.attempt);
    expect(asked).toEqual([`GET /connected_accounts/${signIn.account}`]);
    expect(await install(t, signIn.serverId)).toEqual({ ...before, attempt: { ...before.attempt, id: attempt } });
  });

  test("works once: the link's own id finishes nothing afterwards", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    await comeBack(t, signIn);
    const waiting = await install(t, signIn.serverId);

    const again = await returnTo(t, signIn);
    expect(again.headers.get("Location")).toBeNull();
    expect(await again.text()).toContain(NO_MATCH);
    const { serverId, attempt: attemptId } = signIn;
    await expect(
      t.withIdentity(alice).action(api.connectors.finish.finishConnection, { serverId, attemptId }),
    ).rejects.toThrow(NO_MATCH);
    expect(await install(t, serverId)).toEqual(waiting);

    // Starting again gets a link of its own, and the first key is deleted.
    const own = await pressConnect(t);
    expect(await finishOnPage(t, await comeBack(t, own), alice)).toEqual({ name: "Twilio" });
    await settle(t);
    expect([...held.keys()]).toEqual([own.account]);
  });

  test("gives every window an id of its own", async () => {
    const t = setup();
    const ids: (string | null)[] = [];
    for (const signIn of [await pressConnect(t), await pressConnect(t, "acmekeys")]) {
      const page = new URL((await comeBack(t, signIn)).headers.get("Location")!);
      ids.push(new URLSearchParams(page.hash.slice(1)).get("attempt"));
    }
    expect(new Set(ids).size).toBe(2);
  });

  test("works once when the window comes back twice at the same moment", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    const answers = await Promise.all([comeBack(t, signIn), comeBack(t, signIn)]);
    const passedOn = answers.filter((answer) => answer.headers.has("Location"));
    expect(passedOn).toHaveLength(1);
    expect(await finishOnPage(t, passedOn[0]!, alice)).toEqual({ name: "Twilio" });
  });

  test.each([
    ["Composio has no key yet", () => {}, NOT_FINISHED],
    ["Composio couldn't use the key", ({ account }: SignIn) => void (held.get(account)!.status = "FAILED"), NOT_FINISHED],
    ["Composio is down", () => void (down = true), "The connection service didn't answer. Try again in a moment."],
  ])("closes the link and deletes the account when %s", async (_label, arrange, reason) => {
    const t = setup();
    const signIn = await pressConnect(t);
    arrange(signIn);

    const page = await returnTo(t, signIn);
    expect(page.headers.get("Location")).toBeNull();
    expect(await page.text()).toContain(JSON.stringify(reason).slice(1, -1));
    const { connections } = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(connections).toMatchObject([{ status: "error", error: reason }]);

    down = false;
    const late = await comeBack(t, signIn);
    expect(late.headers.get("Location")).toBeNull();
    expect(await late.text()).toContain(NO_MATCH);
    await settle(t);
    expect([...held.keys()]).toEqual([]);
  });

  test("leaves a connection that works alone when the new sign-in isn't finished", async () => {
    const t = setup();
    const live = await pressConnect(t);
    await finishOnPage(t, await comeBack(t, live), alice);
    await settle(t);
    const working = await install(t, live.serverId);

    const again = await pressConnect(t);
    expect(await (await returnTo(t, again)).text()).toContain(NOT_FINISHED);
    await settle(t);
    expect([...held.keys()]).toEqual([live.account]);
    expect(await install(t, live.serverId)).toEqual(working);
  });

  test("says when access has ended, deletes the key and asks Composio nothing", async () => {
    const t = setup();
    const endAccess = await seatAlice(t);
    const signIn = await pressConnect(t);
    await endAccess();
    asked = [];

    const page = await comeBack(t, signIn);
    expect(page.headers.get("Location")).toBeNull();
    expect(await page.text()).toContain(ACCESS_ENDED);
    expect(asked).toEqual([]);
    await settle(t);
    expect([...held.keys()]).toEqual([]);
  });

  test.each([
    ["the person stopped", { status: "failed" }, NOT_FINISHED],
    ["the link isn't the one we made", { attempt: "made-up" }, NO_MATCH],
    ["the account isn't the one we asked for", { connected_account_id: "ca_other" }, NO_MATCH],
    ["the connection doesn't exist", { server: "made-up" }, NO_MATCH],
  ])("says why when %s", async (_label, answer, reason) => {
    const t = setup();
    const signIn = await pressConnect(t);
    const page = await comeBack(t, signIn, answer);
    expect(page.headers.get("Location")).toBeNull();
    expect(await page.text()).toContain(JSON.stringify(reason).slice(1, -1));
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "pending" });
  });

  test("says so when the link is over half an hour old", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    vi.advanceTimersByTime(31 * 60 * 1000);
    const page = await comeBack(t, signIn);
    expect(page.headers.get("Location")).toBeNull();
    expect(await page.text()).toContain("That sign-in link expired. Try connecting again.");
  });
});

describe("finishing on the app's page", () => {
  test("connects the app for the person who started it, once", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    const answer = await comeBack(t, signIn);

    expect(await finishOnPage(t, answer, alice)).toEqual({ name: "Twilio" });
    await settle(t);

    const connected = await install(t, signIn.serverId);
    expect(connected).toMatchObject({ status: "connected", connectedAccountId: signIn.account });
    expect(connected.pinnedAccountId).toBe(signIn.account);
    await expect(finishOnPage(t, answer, alice)).rejects.toThrow(NO_MATCH);
    expect(await install(t, signIn.serverId)).toEqual(connected);
  });

  test("only takes an id the page was given", async () => {
    const t = setup();
    const { serverId, attempt, account } = await pressConnect(t);
    held.get(account)!.status = "ACTIVE";
    const before = await install(t, serverId);
    await expect(
      t.withIdentity(alice).action(api.connectors.finish.finishConnection, { serverId, attemptId: attempt }),
    ).rejects.toThrow(NO_MATCH);
    expect(await install(t, serverId)).toEqual(before);
  });

  test("connects it once when the page is open twice", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    const answer = await comeBack(t, signIn);
    asked = [];

    const both = await Promise.allSettled([finishOnPage(t, answer, alice), finishOnPage(t, answer, alice)]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(asked.filter((call) => call === `GET /connected_accounts/${signIn.account}`)).toHaveLength(1);
    await settle(t);

    expect([...held.keys()]).toEqual([signIn.account]);
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "connected", connectedAccountId: signIn.account });
  });

  test("connects an app installed from the store the same way", async () => {
    const t = setup();
    const id = await t.run((ctx) =>
      ctx.db.insert("integrations", {
        userId: "dev",
        name: "Acme Keys",
        mcpUrl: "https://backend.composio.dev/v3/mcp/m1/mcp",
        authMode: "none",
        composio: { slug: "acmekeys", authConfigId: "ac_1", mcpServerId: "m1" },
        enabled: true,
        status: "approved",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const { serverId } = await t.withIdentity(alice).action(api.integrationStore.install, { id });
    await t.withIdentity(alice).action(api.integrationStore.startComposioConnect, { id: serverId });
    const answer = await comeBack(t, await started(t, serverId));

    expect(await finishOnPage(t, answer, alice)).toEqual({ name: "Acme Keys" });
    expect(await install(t, serverId)).toMatchObject({ status: "connected" });
  });

  test("by someone else connects nothing, deletes their key and says so in Settings", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    const answer = await comeBack(t, signIn);

    await expect(finishOnPage(t, answer, mallory)).rejects.toThrow(SOMEONE_ELSE);
    await settle(t);

    expect([...held.keys()]).toEqual([]);
    const { connections } = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(connections).toMatchObject([
      { status: "error", error: "This sign-in came back to a different FES AI account. Try connecting again." },
    ]);
    await expect(finishOnPage(t, answer, alice)).rejects.toThrow(NO_MATCH);
  });

  test("by someone else leaves a connection that works alone", async () => {
    const t = setup();
    const live = await pressConnect(t);
    await finishOnPage(t, await comeBack(t, live), alice);
    await settle(t);
    const working = await install(t, live.serverId);

    const again = await pressConnect(t);
    await expect(finishOnPage(t, await comeBack(t, again), mallory)).rejects.toThrow(SOMEONE_ELSE);
    await settle(t);

    expect([...held.keys()]).toEqual([live.account]);
    expect(await install(t, live.serverId)).toEqual(working);
  });

  test.each([
    ["signs in at its provider", "OAUTH2"],
    ["is Bill.com", "BILLCOM_AUTH"],
    ["uses a Google service account", "GOOGLE_SERVICE_ACCOUNT"],
    ["is of a kind Composio doesn't name", undefined],
  ])("connects nothing when the app %s, because Composio's check wasn't used", async (_label, authScheme) => {
    const t = setup();
    const signIn = await pressConnect(t, "gmail");
    held.get(signIn.account)!.authScheme = authScheme;
    const answer = await comeBack(t, signIn);

    await expect(finishOnPage(t, answer, alice)).rejects.toThrow(UNCONFIRMED);
    await settle(t);

    expect([...held.keys()]).toEqual([]);
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "error", error: UNCONFIRMED });
  });

  test("leaves a connection that works alone when Connect is pressed again meanwhile", async () => {
    const t = setup();
    const live = await pressConnect(t);
    await finishOnPage(t, await comeBack(t, live), alice);
    await settle(t);

    const answer = await comeBack(t, await pressConnect(t));
    let newest: SignIn | undefined;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      vi.stubGlobal("fetch", async (...call: Parameters<typeof fakeComposio>) => fakeComposio(...call));
      newest = await pressConnect(t);
      return fakeComposio(input, init);
    });
    await expect(finishOnPage(t, answer, alice)).rejects.toThrow(STALE);
    await settle(t);
    expect(await install(t, live.serverId)).toMatchObject({ status: "connected", connectedAccountId: live.account });

    expect(await finishOnPage(t, await comeBack(t, newest!), alice)).toEqual({ name: "Twilio" });
    await settle(t);
    expect([...held.keys()]).toEqual([newest!.account]);
  });

  test.each([
    ["someone else", { user: mallory.subject }],
    ["another app", { toolkit: "gmail" }],
  ])("connects nothing when Composio lists the account for %s", async (_label, listed) => {
    const t = setup();
    const signIn = await pressConnect(t);
    Object.assign(held.get(signIn.account)!, listed);
    await expect(finishOnPage(t, await comeBack(t, signIn), alice)).rejects.toThrow(NO_MATCH);
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "error" });
  });

  test("isn't open to a person whose access has ended", async () => {
    const t = setup();
    const endAccess = await seatAlice(t);
    const signIn = await pressConnect(t);
    const answer = await comeBack(t, signIn);
    await endAccess();
    await expect(finishOnPage(t, answer, alice)).rejects.toMatchObject({ data: { code: "NOT_A_MEMBER" } });
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "pending" });
  });

  test("connects nothing when access ends while Composio is answering", async () => {
    const t = setup();
    const endAccess = await seatAlice(t);
    const signIn = await pressConnect(t);
    const answer = await comeBack(t, signIn);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "GET") await endAccess();
      return fakeComposio(input, init);
    });
    await expect(finishOnPage(t, answer, alice)).rejects.toThrow(ACCESS_ENDED);
    await settle(t);
    expect([...held.keys()]).toEqual([]);
    expect(await install(t, signIn.serverId)).toMatchObject({ status: "pending" });
  });

  test("says to try again when Composio is down, and a new try works", async () => {
    const t = setup();
    const first = await pressConnect(t);
    const answer = await comeBack(t, first);
    down = true;
    await expect(finishOnPage(t, answer, alice)).rejects.toThrow("The connection service didn't answer. Try again in a moment.");
    down = false;

    const second = await pressConnect(t);
    expect(await finishOnPage(t, await comeBack(t, second), alice)).toEqual({ name: "Twilio" });
    await settle(t);
    expect([...held.keys()]).toEqual([second.account]);
  });
});

describe("a key nobody finishes with", () => {
  test("is deleted, and the app's page can't finish it any more", async () => {
    const t = setup();
    const signIn = await pressConnect(t);
    const answer = await comeBack(t, signIn);
    await leaveIt(t);

    expect([...held.keys()]).toEqual([]);
    await expect(finishOnPage(t, answer, alice)).rejects.toThrow(NO_MATCH);
    const { attempt, status } = await install(t, signIn.serverId);
    expect({ attempt, status }).toEqual({ attempt: undefined, status: "pending" });
  });

  test("is deleted when the person who started has lost access", async () => {
    const t = setup();
    const endAccess = await seatAlice(t);
    const signIn = await pressConnect(t);
    held.get(signIn.account)!.status = "ACTIVE";
    await endAccess();
    await leaveIt(t);
    expect([...held.keys()]).toEqual([]);
  });

  test("isn't deleted a second time after it was refused", async () => {
    const t = setup();
    const endAccess = await seatAlice(t);
    const signIn = await pressConnect(t);
    await endAccess();
    await comeBack(t, signIn);
    await settle(t);
    expect([...held.keys()]).toEqual([]);

    asked = [];
    await leaveIt(t);
    expect(asked).toEqual([]);
    expect((await install(t, signIn.serverId)).attempt).toBeUndefined();
  });
});

test("with the check off, the callback says when access has ended, and deletes the key", async () => {
  vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "off");
  const t = setup();
  const endAccess = await seatAlice(t);
  const signIn = await pressConnect(t);
  await endAccess();

  const page = await comeBack(t, signIn);
  await settle(t);

  expect(await page.text()).toContain(ACCESS_ENDED);
  expect([...held.keys()]).toEqual([]);
  expect(await install(t, signIn.serverId)).toMatchObject({ status: "pending" });
});
