/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { resolveMcpServerConfigs } from "../inference/mcpResolve";
import schema from "../schema";

// Settings > Connectors end to end against a fake Composio. No test here
// reaches the real API: `fetch` is stubbed with a router that answers like
// REST v3.1 and records every call.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };
const mallory = { subject: "user_mallory", issuer: "https://test", tokenIdentifier: "https://test|user_mallory" };
const SITE = "https://fes-test.convex.site";
const MCP_URL = "https://backend.composio.dev/tool_router/trs_1/mcp";

type Call = { method: string; path: string; body: unknown; apiKey: string | null };

function fakeComposio(
  accountStatus = "ACTIVE",
  accountToolkit = "gmail",
  accountOwner = alice.subject,
) {
  const calls: Call[] = [];
  let links = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
  const handler = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    calls.push({
      method,
      path: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      apiKey: headers.get("x-api-key"),
    });
    const path = url.pathname.replace("/api/v3.1", "");
    if (method === "POST" && path === "/tool_router/session") {
      return json({ session_id: "trs_1", mcp: { type: "http", url: MCP_URL } });
    }
    if (method === "POST" && path === "/tool_router/session/trs_1/link") {
      links += 1;
      return json({
        link_token: `ln_${links}`,
        redirect_url: `https://connect.composio.dev/link/ln_${links}`,
        connected_account_id: `ca_${links}`,
      });
    }
    if (method === "POST" && path === "/connected_accounts/complete_auth") {
      // Composio's callback verifier: the session is alice's pending ca_1.
      const body = JSON.parse(String(init?.body)) as { session_uri?: string; user_id?: string };
      if (body.session_uri !== "su_1") return json({ error: { message: "Session not found" } }, 404);
      if (body.user_id !== accountOwner) {
        return json({ error: { message: "Callback identity verification failed" } }, 400);
      }
      return json({ connected_account_id: "ca_1", toolkit_slug: accountToolkit, status: "ACTIVE" });
    }
    if (method === "GET" && path === "/connected_accounts") {
      // The documented ownership check: filter by id, owner, toolkit, status.
      const q = url.searchParams;
      const id = q.get("connected_account_ids");
      const matches =
        q.get("user_ids") === accountOwner &&
        q.get("toolkit_slugs") === accountToolkit &&
        q.get("statuses") === accountStatus;
      return json({
        items: matches && id
          ? [{ id, status: accountStatus, user_id: accountOwner, is_disabled: false, toolkit: { slug: accountToolkit } }]
          : [],
      });
    }
    if (method === "GET" && path.startsWith("/connected_accounts/")) {
      return json({
        id: path.split("/").pop(),
        status: accountStatus,
        toolkit: { slug: accountToolkit },
      });
    }
    if (method === "DELETE" && path.startsWith("/connected_accounts/")) {
      return json({ success: true });
    }
    if (method === "GET" && path.startsWith("/toolkits")) {
      return json({ items: [] });
    }
    return json({ error: { message: "not faked" } }, 404);
  };
  return { calls, handler };
}

let composio: ReturnType<typeof fakeComposio>;

beforeEach(() => {
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  composio = fakeComposio();
  vi.stubGlobal("fetch", vi.fn(composio.handler));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function startGmail(t: ReturnType<typeof convexTest>) {
  const result = await t
    .withIdentity(alice)
    .action(api.connectors.flow.connect, { toolkit: "gmail" });
  const row = await t.run((ctx) => ctx.db.get(result.serverId));
  const install = row?.composio && "status" in row.composio ? row.composio : null;
  return { ...result, row, install };
}

function callbackUrl(params: Record<string, string>) {
  return `/composio/oauth/callback?${new URLSearchParams(params)}`;
}

describe("connect start", () => {
  test("creates a direct-tools session and a hosted link, storing only ids", async () => {
    const t = convexTest(schema, modules);
    const { redirectUrl, row, install } = await startGmail(t);

    expect(redirectUrl).toBe("https://connect.composio.dev/link/ln_1");
    const session = composio.calls.find((c) => c.path.endsWith("/tool_router/session"));
    expect(session?.apiKey).toBe("org-test-key");
    expect(session?.body).toMatchObject({
      user_id: "user_alice",
      toolkits: { enable: ["gmail"] },
      search: { enable: false },
      manage_connections: { enable: false },
    });
    const link = composio.calls.find((c) => c.path.endsWith("/link"));
    const callback = new URL((link?.body as { callback_url: string }).callback_url);
    expect(callback.origin + callback.pathname).toBe(`${SITE}/composio/oauth/callback`);
    expect(callback.searchParams.get("attempt")).toBe(install?.attempt?.id);

    expect(row?.url).toBe(MCP_URL);
    expect(row?.headers).toEqual([]);
    expect(install).toMatchObject({
      toolkit: "gmail",
      status: "pending",
      sessionId: "trs_1",
      attempt: { connectedAccountId: "ca_1" },
    });
    expect(JSON.stringify(row)).not.toContain("org-test-key");
  });

  test("a second click reuses the session and replaces the attempt", async () => {
    const t = convexTest(schema, modules);
    const first = await startGmail(t);
    const second = await startGmail(t);
    expect(second.serverId).toBe(first.serverId);
    expect(composio.calls.filter((c) => c.path.endsWith("/tool_router/session"))).toHaveLength(1);
    expect(second.install?.attempt?.id).not.toBe(first.install?.attempt?.id);
  });
});

describe("callback", () => {
  test("accepts the stored attempt and goes live once Composio says ACTIVE", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({
        server: serverId,
        attempt: install!.attempt!.id,
        status: "success",
        connected_account_id: "ca_1",
      }),
    );
    expect(await res.text()).toContain('"ok":true');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_1" });

    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.connections).toMatchObject([{ toolkit: "gmail", status: "connected" }]);
  });

  test("rejects a mismatched attempt without asking Composio", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    const before = composio.calls.length;
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: "forged", status: "success", connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain("doesn&#39;t match");
    expect(composio.calls.length).toBe(before);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("rejects a connected account that isn't the one this attempt created", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({
        server: serverId,
        attempt: install!.attempt!.id,
        status: "success",
        connected_account_id: "ca_someone_else",
      }),
    );
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("refuses an ACTIVE account Composio doesn't list under the row owner", async () => {
    composio = fakeComposio("ACTIVE", "gmail", mallory.subject);
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":false');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).not.toMatchObject({ status: "connected" });
  });

  test("an attempt's callback works once", async () => {
    composio = fakeComposio("INITIATED");
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const url = callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" });
    await t.fetch(url);

    // Composio activates the account later; replaying the same link must
    // not finish the connection.
    composio = fakeComposio("ACTIVE");
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const replay = await t.fetch(url);
    expect(await replay.text()).toContain('"ok":false');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("stays pending when Composio hasn't activated the account", async () => {
    composio = fakeComposio("INITIATED");
    vi.stubGlobal("fetch", vi.fn(composio.handler));
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":false');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });
});

describe("callback identity verifier", () => {
  beforeEach(() => {
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "on");
  });

  test("the signed-in owner finishes the connection", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    const result = await t
      .withIdentity(alice)
      .action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" });
    expect(result).toEqual({ name: "Gmail" });
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected", connectedAccountId: "ca_1" });
  });

  test("someone else finishing the link can't attach their account", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    await expect(
      t.withIdentity(mallory).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" }),
    ).rejects.toThrow();
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("the unauthenticated callback no longer finishes anything", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    const res = await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    expect(await res.text()).toContain('"ok":false');
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "pending" });
  });

  test("is refused while the flag is off", async () => {
    vi.stubEnv("COMPOSIO_CALLBACK_VERIFIER", "");
    const t = convexTest(schema, modules);
    await startGmail(t);
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.completeVerifiedAuth, { sessionUri: "su_1" }),
    ).rejects.toThrow();
  });
});

describe("stale failures", () => {
  test("a failure for an older attempt leaves the newer attempt alone", async () => {
    const t = convexTest(schema, modules);
    const first = await startGmail(t);
    const second = await startGmail(t);
    expect(second.install?.attempt?.id).not.toBe(first.install?.attempt?.id);

    await t.mutation(internal.connectors.rows.markError, {
      serverId: first.serverId,
      attemptId: first.install!.attempt!.id,
      error: "The sign-in didn't finish. Try connecting again.",
    });
    const kept = await t.run((ctx) => ctx.db.get(first.serverId));
    expect(kept?.composio).toMatchObject({ status: "pending", attempt: { id: second.install!.attempt!.id } });

    await t.mutation(internal.connectors.rows.markError, {
      serverId: second.serverId,
      attemptId: second.install!.attempt!.id,
      error: "The sign-in didn't finish. Try connecting again.",
    });
    const failed = await t.run((ctx) => ctx.db.get(second.serverId));
    expect(failed?.composio).toMatchObject({ status: "error" });
  });
});

describe("disconnect", () => {
  test("deletes the account at Composio (with revoke) and the row", async () => {
    const t = convexTest(schema, modules);
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    await t.withIdentity(alice).action(api.connectors.flow.disconnect, { serverId, revoke: true });

    const del = composio.calls.find((c) => c.method === "DELETE");
    expect(del?.path).toBe("/api/v3.1/connected_accounts/ca_1?revoke_on_delete=true");
    expect(await t.run((ctx) => ctx.db.get(serverId))).toBeNull();
  });

  test("refuses another user's connector", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    await expect(
      t.withIdentity(mallory).action(api.connectors.flow.disconnect, { serverId }),
    ).rejects.toThrow();
    expect(await t.run((ctx) => ctx.db.get(serverId))).not.toBeNull();
  });
});

describe("header injection", () => {
  const row = {
    id: "srv_1",
    name: "Gmail",
    url: MCP_URL,
    composio: true,
    headers: [{ key: "X-Api-Key", valueCipher: "stale-copy" }],
  };

  test("attaches the org key from env at call time and drops any stored copy", async () => {
    const [config] = await resolveMcpServerConfigs([row], {
      persistRefreshedTokens: async () => {},
    });
    expect(config.headers).toEqual([{ key: "x-api-key", value: "org-test-key" }]);
  });

  test.each([
    ["another host", "https://attacker.example/tool_router/trs_1/mcp"],
    ["a lookalike host", "https://backend.composio.dev.attacker.example/tool_router/trs_1/mcp"],
    ["another port", "https://backend.composio.dev:8443/tool_router/trs_1/mcp"],
    ["plain http", "http://backend.composio.dev/tool_router/trs_1/mcp"],
    ["a non-MCP path", "https://backend.composio.dev/api/v3.1/tool_router/session"],
  ])("never sends the org key to %s", async (_label, url) => {
    const configs = await resolveMcpServerConfigs([{ ...row, url }], {
      persistRefreshedTokens: async () => {},
    });
    const sent = configs.flatMap((c) => c.headers.map((h) => h.value));
    expect(sent).not.toContain("org-test-key");
  });

  test("drops Composio rows when the server has no key", async () => {
    vi.stubEnv("COMPOSIO_API_KEY", "");
    const configs = await resolveMcpServerConfigs([row], {
      persistRefreshedTokens: async () => {},
    });
    expect(configs).toEqual([]);
  });
});

describe("settings edits", () => {
  test("a connector's address and headers can't be changed from server settings", async () => {
    const t = convexTest(schema, modules);
    const { serverId } = await startGmail(t);
    await t.mutation(internal.connectors.rows.setSession, {
      serverId,
      sessionId: "trs_1",
      mcpUrl: MCP_URL,
    });
    const asAlice = t.withIdentity(alice);

    await expect(
      asAlice.mutation(api.mcpServers.updateServer, {
        id: serverId,
        url: "https://attacker.example/mcp",
      }),
    ).rejects.toThrow();
    await expect(
      asAlice.mutation(api.mcpServers.updateServer, {
        id: serverId,
        headers: [{ key: "x-api-key", value: "planted" }],
      }),
    ).rejects.toThrow();
    await asAlice.mutation(api.mcpServers.updateServer, { id: serverId, name: "Work mail" });

    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row).toMatchObject({ name: "Work mail", url: MCP_URL, headers: [] });
  });
});

describe("missing key", () => {
  test("overview says not configured and connect explains instead of crashing", async () => {
    vi.stubEnv("COMPOSIO_API_KEY", "");
    const t = convexTest(schema, modules);
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.configured).toBe(false);
    expect(view.curated.map((c) => c.slug)).toContain("quickbooks");
    await expect(
      t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit: "gmail" }),
    ).rejects.toThrow("Connectors are not set up on this server.");
    expect(composio.calls).toEqual([]);
  });
});

async function sign(secret: string, id: string, ts: string, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
}

describe("expiry webhook", () => {
  async function connectedGmail(t: ReturnType<typeof convexTest>) {
    const { serverId, install } = await startGmail(t);
    await t.fetch(
      callbackUrl({ server: serverId, attempt: install!.attempt!.id, connected_account_id: "ca_1" }),
    );
    return serverId;
  }
  const body = JSON.stringify({
    id: "msg_1",
    type: "composio.connected_account.expired",
    data: { id: "ca_1", toolkit: { slug: "gmail" } },
  });

  test("a signed expired event marks the connector Needs reconnect", async () => {
    vi.stubEnv("COMPOSIO_WEBHOOK_SECRET", "whsec_test");
    const t = convexTest(schema, modules);
    const serverId = await connectedGmail(t);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await t.fetch("/composio/webhook", {
      method: "POST",
      body,
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": ts,
        "webhook-signature": await sign("whsec_test", "msg_1", ts, body),
      },
    });
    expect(res.status).toBe(204);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "needs_reconnect" });
    const view = await t.withIdentity(alice).query(api.connectors.overview.overview, {});
    expect(view.connections[0].status).toBe("needs_reconnect");
  });

  test("a redelivered webhook id is acknowledged and applied only once", async () => {
    vi.stubEnv("COMPOSIO_WEBHOOK_SECRET", "whsec_test");
    const t = convexTest(schema, modules);
    const serverId = await connectedGmail(t);
    const ts = String(Math.floor(Date.now() / 1000));
    const deliver = async () =>
      t.fetch("/composio/webhook", {
        method: "POST",
        body,
        headers: {
          "webhook-id": "msg_1",
          "webhook-timestamp": ts,
          "webhook-signature": await sign("whsec_test", "msg_1", ts, body),
        },
      });
    expect((await deliver()).status).toBe(204);
    // The user reconnects the same account before the redelivery lands.
    await t.run(async (ctx) => {
      const row = await ctx.db.get(serverId);
      if (row?.composio && "status" in row.composio) {
        await ctx.db.patch(serverId, { composio: { ...row.composio, status: "connected" } });
      }
    });

    expect((await deliver()).status).toBe(204);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected" });
  });

  test("processed webhook ids are swept after a day", async () => {
    const t = convexTest(schema, modules);
    const day = 24 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await ctx.db.insert("composioWebhookEvents", { webhookId: "old", receivedAt: Date.now() - day - 1 });
      await ctx.db.insert("composioWebhookEvents", { webhookId: "fresh", receivedAt: Date.now() });
    });
    await t.mutation(internal.connectors.webhooks.sweepProcessed, {});
    const left = await t.run((ctx) => ctx.db.query("composioWebhookEvents").collect());
    expect(left.map((e) => e.webhookId)).toEqual(["fresh"]);
  });

  test("a bad signature is rejected and changes nothing", async () => {
    vi.stubEnv("COMPOSIO_WEBHOOK_SECRET", "whsec_test");
    const t = convexTest(schema, modules);
    const serverId = await connectedGmail(t);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await t.fetch("/composio/webhook", {
      method: "POST",
      body,
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": ts,
        "webhook-signature": await sign("wrong", "msg_1", ts, body),
      },
    });
    expect(res.status).toBe(401);
    const row = await t.run((ctx) => ctx.db.get(serverId));
    expect(row?.composio).toMatchObject({ status: "connected" });
  });
});

describe("legacy migration", () => {
  test("moves old installs to the session shape and strips the stored key", async () => {
    const t = convexTest(schema, modules);
    const serverId = await t.run(async (ctx) => {
      const listing = await ctx.db.insert("integrations", {
        userId: "admin",
        name: "GitHub",
        enabled: true,
        status: "approved",
        mcpUrl: "https://backend.composio.dev/v3/mcp/srv/mcp",
        composio: { slug: "github", authConfigId: "ac_1", mcpServerId: "srv" },
        createdAt: 0,
        updatedAt: 0,
      });
      return ctx.db.insert("mcpServers", {
        userId: "user_alice",
        name: "GitHub",
        url: "https://backend.composio.dev/v3/mcp/srv/mcp?user_id=user_alice",
        enabled: true,
        integrationId: listing,
        authMode: "headers",
        headers: [{ key: "x-api-key", valueCipher: "cipher" }],
        composio: { connected: true, connectedAccountId: "ca_old" },
        createdAt: 0,
        updatedAt: 0,
      });
    });
    await t.mutation(internal.connectors.migrate.legacyRows, {});
    const row = await t.run((ctx) => ctx.db.get(serverId as Id<"mcpServers">));
    expect(row?.composio).toEqual({
      toolkit: "github",
      status: "connected",
      connectedAccountId: "ca_old",
    });
    expect(row?.headers).toEqual([]);
  });
});
