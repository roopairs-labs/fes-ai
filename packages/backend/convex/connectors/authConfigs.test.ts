/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { currentInstall } from "./rows";

// Which permissions people are asked for, and that a refused small set never
// stops anyone. `fetch` is a fake Composio; no test here reaches the real one.

const modules = import.meta.glob("/convex/**/*.ts");
const person = (name: string) => ({
  subject: `user_${name}`,
  issuer: "https://test",
  tokenIdentifier: `https://test|user_${name}`,
});
const alice = person("alice");
const ben = person("ben");

const SMALL = "ac_small_1";
const GMAIL_SCOPES = "https://mail.google.com/,https://www.googleapis.com/auth/userinfo.email";

type Call = { method: string; path: string; body: Record<string, unknown> };
let calls: Call[];
/** Answers a request with this status instead. */
let refuse: (call: Call) => number | undefined;
let made: Record<string, number>;

const nextId = (kind: string) => `${kind}_${(made[kind] = (made[kind] ?? 0) + 1)}`;

async function fakeComposio(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const call: Call = {
    method: init?.method ?? "GET",
    path: new URL(String(input)).pathname.replace(/^\/api\/v3(\.1)?/, ""),
    body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
  };
  calls.push(call);
  const status = refuse(call);
  if (status) return Response.json({ error: { message: "Refused" } }, { status });
  if (call.path === "/auth_configs") {
    return Response.json({ auth_config: { id: nextId("ac_small") } }, { status: 201 });
  }
  if (call.path === "/tool_router/session") {
    const id = nextId("trs");
    return Response.json({
      session_id: id,
      mcp: { url: `https://backend.composio.dev/tool_router/${id}/mcp` },
    });
  }
  if (call.path.endsWith("/link")) {
    const id = nextId("ca");
    return Response.json({
      redirect_url: `https://connect.composio.dev/link/${id}`,
      connected_account_id: id,
    });
  }
  return Response.json({});
}

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const connect = (t: T, who = alice, toolkit = "gmail") =>
  t.withIdentity(who).action(api.connectors.flow.connect, { toolkit });

const install = async (t: T, serverId: Id<"mcpServers">) =>
  currentInstall(await t.run((ctx) => ctx.db.get(serverId)))!;

async function finish(t: T, serverId: Id<"mcpServers">) {
  const row = await install(t, serverId);
  if (!row.attempt) throw new Error("No sign-in is under way.");
  return t.mutation(internal.connectors.rows.markConnected, {
    serverId,
    attemptId: row.attempt.id,
    connectedAccountId: row.attempt.connectedAccountId,
  });
}

/** Sign in and let the connection get its session. */
async function finishAndPin(t: T, serverId: Id<"mcpServers">) {
  await finish(t, serverId);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

const sent = (path: string) => calls.filter((call) => call.path === path);
/** The auth config each link session was made with, in order. */
const signedInWith = (toolkit = "gmail") =>
  sent("/tool_router/session")
    .filter(({ body }) => !body.connected_accounts)
    .map(({ body }) => (body.auth_configs as Record<string, string> | undefined)?.[toolkit]);
const asksForMore = async (t: T, toolkit = "gmail", who = alice) =>
  (await t.withIdentity(who).query(api.connectors.overview.overview, {})).curated.find(
    ({ slug }) => slug === toolkit,
  )?.asksForMore;

beforeEach(() => {
  calls = [];
  made = {};
  refuse = () => undefined;
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "test-key");
  vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
  vi.stubGlobal("fetch", vi.fn(fakeComposio));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the small sign-in", () => {
  test("the first person to connect makes it, and the next one uses it again", async () => {
    const t = setup();
    const { serverId } = await connect(t);
    await finish(t, serverId);
    await connect(t, ben);

    expect(sent("/auth_configs").map(({ body }) => body)).toEqual([
      {
        toolkit: { slug: "gmail" },
        auth_config: {
          type: "use_composio_managed_auth",
          name: "FES AI gmail",
          credentials: { scopes: GMAIL_SCOPES },
          is_enabled_for_tool_router: true,
        },
      },
    ]);
    expect(signedInWith()).toEqual([SMALL, SMALL]);
    expect(await asksForMore(t)).toBe(false);
  });

  test("the session offers only the tools that go with it", async () => {
    const t = setup();
    await connect(t);
    const { enable } = (
      sent("/tool_router/session")[0]!.body.tools as { gmail: { enable: string[] } }
    ).gmail;
    expect(enable).toContain("GMAIL_SEND_EMAIL");
    expect(enable).not.toContain("GMAIL_DELETE_MESSAGE");
  });

  test("a store listing's connect uses it too, not the listing's own", async () => {
    const t = setup();
    const serverId = await listingRow(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    expect(signedInWith()).toEqual([SMALL]);
  });

  test("an app without a list keeps Composio's own sign-in", async () => {
    const t = setup();
    await connect(t, alice, "slack");
    expect(sent("/auth_configs")).toEqual([]);
    expect(signedInWith("slack")).toEqual([undefined]);
  });

  test("when two people make one at once, the first saved wins and the other is deleted", async () => {
    const t = setup();
    const save = (authConfigId: string) =>
      t.mutation(internal.connectors.authConfigs.save, {
        toolkit: "gmail",
        scopes: GMAIL_SCOPES,
        authConfigId,
      });
    expect(await save("ac_first")).toBe("ac_first");
    expect(await save("ac_second")).toBe("ac_first");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(calls).toEqual([expect.objectContaining({ method: "DELETE", path: "/auth_configs/ac_second" })]);
  });
});

/** Gmail installed from a store listing, not signed in yet. */
async function listingRow(t: T): Promise<Id<"mcpServers">> {
  return t.run(async (ctx) => {
    const now = Date.now();
    const integrationId = await ctx.db.insert("integrations", {
      userId: "dev",
      name: "Gmail",
      author: "Composio",
      verified: true,
      mcpUrl: "https://backend.composio.dev/v3/mcp/x/mcp",
      authMode: "none",
      tools: [],
      enabled: true,
      status: "approved",
      createdAt: now,
      updatedAt: now,
      composio: { slug: "gmail", authConfigId: "ac_listing", mcpServerId: "m1" },
    });
    return ctx.db.insert("mcpServers", {
      userId: alice.subject,
      name: "Gmail",
      url: "https://backend.composio.dev/api/v3.1",
      enabled: true,
      authMode: "headers",
      headers: [],
      integrationId,
      composio: { toolkit: "gmail", status: "pending" },
      createdAt: now,
      updatedAt: now,
    });
  });
}

describe("a refused small sign-in stops nobody", () => {
  const usesSmall = ({ body }: Call) => JSON.stringify(body).includes("ac_small");

  test.each<[string, (call: Call) => number | undefined]>([
    ["making the auth config", ({ path }) => (path === "/auth_configs" ? 400 : undefined)],
    ["our key writing auth configs", ({ path }) => (path === "/auth_configs" ? 403 : undefined)],
    ["the session", (call) => (usesSmall(call) ? 400 : undefined)],
    ["the link", ({ path }) => (path === "/tool_router/session/trs_1/link" ? 400 : undefined)],
    ["the link, as an outage", ({ path }) => (path === "/tool_router/session/trs_1/link" ? 500 : undefined)],
  ])("Composio refuses %s: the same click connects the old way", async (_, refusal) => {
    const t = setup();
    refuse = refusal;
    const { serverId, redirectUrl } = await connect(t);
    expect(redirectUrl).toMatch(/^https:\/\/connect\.composio\.dev\//);
    expect(signedInWith().at(-1)).toBeUndefined();
    expect(await finish(t, serverId)).toMatchObject({ status: "connected" });
    // The card stops promising the small set, until Composio takes it.
    expect(await asksForMore(t)).toBe(true);
    refuse = () => undefined;
    await connect(t, ben);
    expect(signedInWith().at(-1)).toMatch(/^ac_small/);
    expect(await asksForMore(t)).toBe(false);
  });

  test("a store listing falls back to its own auth config", async () => {
    const t = setup();
    refuse = ({ path }) => (path === "/auth_configs" ? 400 : undefined);
    const serverId = await listingRow(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    expect(signedInWith()).toEqual(["ac_listing"]);
  });

  test("Google's page blocks it: connecting again goes the old way", async () => {
    const t = setup();
    await connect(t);
    expect(await asksForMore(t)).toBe(false);
    const { serverId } = await connect(t);
    expect(signedInWith()).toEqual([SMALL, undefined]);
    // The page that is open now asks for more, and only for this person.
    expect(await asksForMore(t)).toBe(true);
    expect(await asksForMore(t, "gmail", ben)).toBe(false);
    expect(await finish(t, serverId)).toMatchObject({ status: "connected" });
    // A sign-in that went the old way proves nothing about the small one.
    expect(await t.run((ctx) => ctx.db.query("composioAuthConfigs").first())).not.toHaveProperty("provenAt");
  });

  test("a page that asks for more keeps its warning when the small one works for somebody else", async () => {
    const t = setup();
    await connect(t);
    await connect(t);
    const { serverId } = await connect(t, ben);
    await finishAndPin(t, serverId);
    expect(signedInWith()).toEqual([SMALL, undefined, SMALL]);
    expect(await asksForMore(t)).toBe(true);
    // The next press asks for the small set again.
    await connect(t);
    expect(signedInWith().at(-1)).toBe(SMALL);
    expect(await asksForMore(t)).toBe(false);
  });

  test("a page that asks for the small set gets no warning when somebody else is refused it", async () => {
    const t = setup();
    const { serverId } = await connect(t);
    refuse = (call) => (usesSmall(call) ? 400 : undefined);
    await connect(t, ben);
    expect(signedInWith().at(-1)).toBeUndefined();
    expect((await install(t, serverId)).attempt).toMatchObject({ authConfigId: SMALL });
    expect(await asksForMore(t)).toBe(false);
    expect(await asksForMore(t, "gmail", ben)).toBe(true);
    // Whoever has no page open gets the wider one.
    expect(await asksForMore(t, "gmail", person("cat"))).toBe(true);
    // And so does her next press.
    await connect(t);
    expect(signedInWith().at(-1)).toBeUndefined();
    expect(await asksForMore(t)).toBe(true);
  });

  test("once it has worked for someone, an unfinished try gets it again", async () => {
    const t = setup();
    const { serverId } = await connect(t);
    await finishAndPin(t, serverId);
    await connect(t, ben);
    await connect(t, ben);
    expect(new Set(signedInWith())).toEqual(new Set([SMALL]));
  });

  test("Composio refuses the finished connection its session: signing in again goes the old way and works", async () => {
    const t = setup();
    const { serverId } = await connect(t);
    const account = (await install(t, serverId)).attempt!.connectedAccountId;
    refuse = ({ path, body }) =>
      path === "/tool_router/session" && JSON.stringify(body.connected_accounts ?? "").includes(account)
        ? 400
        : undefined;
    await finishAndPin(t, serverId);
    expect((await install(t, serverId)).status).toBe("needs_reconnect");

    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    expect(signedInWith()).toEqual([SMALL, undefined]);
    await finishAndPin(t, serverId);
    const { status, connectedAccountId, pinnedAccountId } = await install(t, serverId);
    expect(status).toBe("connected");
    expect(pinnedAccountId).toBe(connectedAccountId);
  });

  test("Composio doesn't answer when we make the auth config: the same click connects the old way", async () => {
    const t = setup();
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/auth_configs") ? Promise.reject(new TypeError("fetch failed")) : fakeComposio(input, init),
    );
    const { serverId } = await connect(t);
    expect(signedInWith()).toEqual([undefined]);
    expect(await finish(t, serverId)).toMatchObject({ status: "connected" });
  });

  test("finishing an older sign-in proves nothing about the small one tried after it", async () => {
    const t = setup();
    await connect(t);
    const { serverId } = await connect(t);
    // The third click asks for the small set again, and its link gets no answer.
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/link") ? Promise.reject(new TypeError("fetch failed")) : fakeComposio(input, init),
    );
    await expect(connect(t)).rejects.toThrow("didn't answer");
    expect(signedInWith()).toEqual([SMALL, undefined, SMALL]);
    await finishAndPin(t, serverId);
    expect((await install(t, serverId)).status).toBe("connected");
    expect(await t.run((ctx) => ctx.db.query("composioAuthConfigs").first())).not.toHaveProperty("provenAt");
  });
});

describe("COMPOSIO_DEFAULT_PERMISSIONS goes back", () => {
  test.each(["all", "gmail", "Outlook, Gmail"])("%s: Gmail asks the old way", async (value) => {
    vi.stubEnv("COMPOSIO_DEFAULT_PERMISSIONS", value);
    const t = setup();
    await connect(t);
    expect(sent("/auth_configs")).toEqual([]);
    expect(signedInWith()).toEqual([undefined]);
    expect(await asksForMore(t)).toBe(true);
    // All its tools come back too.
    expect(sent("/tool_router/session")[0]!.body).not.toHaveProperty("tools");
  });

  test("another app isn't touched", async () => {
    vi.stubEnv("COMPOSIO_DEFAULT_PERMISSIONS", "outlook");
    const t = setup();
    await connect(t);
    expect(signedInWith()).toEqual([SMALL]);
  });
});

describe("people already connected", () => {
  async function connectedBefore(t: T) {
    const serverId = await listingRow(t);
    await t.run((ctx) =>
      ctx.db.patch(serverId, {
        composio: {
          toolkit: "gmail",
          status: "connected",
          sessionId: "trs_old",
          linkSessionId: "trs_old_link",
          connectedAccountId: "ca_old",
          pinnedAccountId: "ca_old",
        },
      }),
    );
    return serverId;
  }

  test("nothing of theirs changes when someone else connects", async () => {
    const t = setup();
    const serverId = await connectedBefore(t);
    const before = await install(t, serverId);
    const other = await connect(t, ben);
    await finish(t, other.serverId);
    expect(await install(t, serverId)).toEqual(before);
    expect(calls.filter(({ method }) => method === "DELETE" || method === "PATCH")).toEqual([]);
  });

  test("signing in again asks for the small set, and the old connection works until it is done", async () => {
    const t = setup();
    const serverId = await connectedBefore(t);
    await t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId });
    expect(signedInWith()).toEqual([SMALL]);
    expect(await install(t, serverId)).toMatchObject({
      status: "connected",
      sessionId: "trs_old",
      connectedAccountId: "ca_old",
      pinnedAccountId: "ca_old",
    });
  });

  test("a new session for an old account names the account, not an auth config", async () => {
    const t = setup();
    const serverId = await connectedBefore(t);
    await t.run((ctx) =>
      ctx.db.patch(serverId, {
        composio: { toolkit: "gmail", status: "connected", connectedAccountId: "ca_old" },
      }),
    );
    await t.action(internal.connectors.flow.pinSession, { serverId, connectedAccountId: "ca_old" });
    const [session] = sent("/tool_router/session");
    expect(session!.body).toMatchObject({ connected_accounts: { gmail: ["ca_old"] } });
    expect(session!.body).not.toHaveProperty("auth_configs");
  });
});
