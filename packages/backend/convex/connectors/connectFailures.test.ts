/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

// What people read when Composio is down or turns a request away, on every
// path that connects an app. `fetch` is a fake Composio whose endpoints can
// be told to fail; no test here reaches the real API.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };

const UNREACHABLE = "The connection service didn't answer. Try again in a moment.";
const REFUSED = "This connection can't be set up right now. Ask your workspace admin for help.";
const NOT_FINISHED = "The sign-in didn't finish. Try connecting again.";

type Endpoint = "session" | "link" | "account" | "redeem" | "search";
/** An HTTP error in Composio's own words, or no answer at all. */
type Failure = { status: number; says: string } | "no answer";

const OUTAGES: [string, Failure][] = [
  ["doesn't answer", "no answer"],
  ["is down", { status: 503, says: "upstream connect error" }],
  ["is rate limiting", { status: 429, says: "ManagedAppRateLimit_Exceeded" }],
];
const REFUSAL: Failure = { status: 400, says: "No auth config ac_123 for this toolkit" };

let failures: Partial<Record<Endpoint, Failure>>;

function fakeComposio(input: RequestInfo | URL): Promise<Response> {
  const path = new URL(String(input)).pathname.replace("/api/v3.1", "");
  const answer = async (endpoint: Endpoint, body: unknown) => {
    const failure = failures[endpoint];
    if (failure === "no answer") throw new TypeError("fetch failed");
    return failure
      ? new Response(JSON.stringify({ error: { message: failure.says } }), { status: failure.status })
      : new Response(JSON.stringify(body));
  };
  if (path === "/tool_router/session") {
    return answer("session", {
      session_id: "trs_1",
      mcp: { url: "https://backend.composio.dev/tool_router/trs_1/mcp" },
    });
  }
  if (path.endsWith("/link")) {
    return answer("link", {
      redirect_url: "https://connect.composio.dev/link/ln_1",
      connected_account_id: "ca_1",
    });
  }
  if (path === "/connected_accounts/complete_auth") {
    return answer("redeem", { connected_account_id: "ca_1", toolkit_slug: "gmail" });
  }
  if (path.startsWith("/connected_accounts/")) {
    return answer("account", { id: "ca_1", status: "ACTIVE", toolkit: { slug: "gmail" } });
  }
  return answer("search", { items: [] });
}

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

const connect = (t: T) =>
  t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit: "gmail" });

async function addListing(t: T, composio: { slug: string; noAuth?: boolean }) {
  return await t.run(async (ctx) =>
    ctx.db.insert("integrations", {
      userId: "dev",
      name: "Gmail",
      mcpUrl: "https://backend.composio.dev/v3/mcp/m1/mcp",
      authMode: "none",
      composio: { ...composio, authConfigId: "ac_1", mcpServerId: "m1" },
      enabled: true,
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

/** What production sends the app: a ConvexError's data, and "Server Error"
 *  in place of any other error's text. */
async function shown(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (error) {
    return error instanceof ConvexError ? error.data : "Server Error";
  }
  return "no error";
}

/** The error the sign-in return page shows and posts back to the app. */
async function returnPageError(t: T, attempt: string, server: string) {
  const query = new URLSearchParams({ server, attempt, connected_account_id: "ca_1" });
  const page = await (await t.fetch(`/composio/oauth/callback?${query}`)).text();
  const posted = /postMessage\((\{.*?\}),"/.exec(page);
  return { page, posted: posted && (JSON.parse(posted[1]!) as { ok: boolean; error?: string }) };
}

async function startSignIn(t: T) {
  const { serverId } = await connect(t);
  const row = await t.run(async (ctx) => ctx.db.get(serverId));
  const install = row!.composio as { attempt: { id: string } };
  return { serverId, attempt: install.attempt.id };
}

let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  failures = {};
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("CONVEX_SITE_URL", "https://fes-test.convex.site");
  vi.stubGlobal("fetch", vi.fn(fakeComposio));
  log = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(OUTAGES)("when Composio %s", (_, failure) => {
  test("connecting says to try again", async () => {
    failures.session = failure;
    expect(await shown(connect(setup()))).toBe(UNREACHABLE);
  });

  test("reconnecting says to try again", async () => {
    const t = setup();
    const { serverId } = await connect(t);
    failures.link = failure;
    expect(await shown(t.withIdentity(alice).action(api.connectors.flow.reconnect, { serverId }))).toBe(UNREACHABLE);
  });

  test("a store sign-in says to try again", async () => {
    const t = setup();
    const id = await addListing(t, { slug: "gmail" });
    const { serverId } = await t.withIdentity(alice).action(api.integrationStore.install, { id });
    failures.link = failure;
    expect(
      await shown(t.withIdentity(alice).action(api.integrationStore.startComposioConnect, { id: serverId })),
    ).toBe(UNREACHABLE);
  });

  test("a store install that needs no sign-in says to try again", async () => {
    const t = setup();
    const id = await addListing(t, { slug: "hackernews", noAuth: true });
    failures.session = failure;
    expect(await shown(t.withIdentity(alice).action(api.integrationStore.install, { id }))).toBe(UNREACHABLE);
  });

  test("searching the catalog says to try again", async () => {
    failures.search = failure;
    expect(
      await shown(setup().withIdentity(alice).action(api.connectors.overview.searchCatalog, { search: "crm" })),
    ).toBe(UNREACHABLE);
  });

  test("the sign-in return page says to try again", async () => {
    const t = setup();
    const { serverId, attempt } = await startSignIn(t);
    failures.account = failure;
    const { page, posted } = await returnPageError(t, attempt, serverId);
    expect(posted).toEqual({ type: "mcp-oauth", ok: false, error: UNREACHABLE });
    expect(page).toContain("The connection service didn&#39;t answer.");
  });

  test("the signed-in return page says to try again", async () => {
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
    const t = setup();
    await connect(t);
    failures.redeem = failure;
    expect(
      await shown(t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" })),
    ).toBe(UNREACHABLE);
  });
});

describe("when Composio turns a request away", () => {
  test("connecting doesn't send people round again", async () => {
    failures.link = REFUSAL;
    expect(await shown(connect(setup()))).toBe(REFUSED);
  });

  test("a store sign-in doesn't either", async () => {
    const t = setup();
    const id = await addListing(t, { slug: "gmail" });
    const { serverId } = await t.withIdentity(alice).action(api.integrationStore.install, { id });
    failures.link = REFUSAL;
    expect(
      await shown(t.withIdentity(alice).action(api.integrationStore.startComposioConnect, { id: serverId })),
    ).toBe(REFUSED);
  });

  test("the sign-in return page asks for a new sign-in", async () => {
    const t = setup();
    const { serverId, attempt } = await startSignIn(t);
    failures.account = { status: 404, says: "Connected account not found" };
    const { posted } = await returnPageError(t, attempt, serverId);
    expect(posted).toEqual({ type: "mcp-oauth", ok: false, error: NOT_FINISHED });
  });

  test("a sign-in that was used already or ran out asks for a new one", async () => {
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
    const t = setup();
    await connect(t);
    failures.redeem = { status: 404, says: "Session not found" };
    expect(
      await shown(t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" })),
    ).toBe(NOT_FINISHED);
  });

  test("Composio's own words reach the log, not the person", async () => {
    failures.link = REFUSAL;
    expect(await shown(connect(setup()))).not.toContain("ac_123");
    expect(log.mock.calls.flat().join(" ")).toContain("No auth config ac_123 for this toolkit");
  });
});
