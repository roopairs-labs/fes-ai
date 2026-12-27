/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import { callbackHtml, OAUTH_FLOW_TTL_MS } from "../mcpOAuthFlow";
import schema from "../schema";

/* A Connect's sign-in link (its OAuth `state`) works for an hour. After that
   the callback's lookup deletes the flow and treats it as missing, so a
   leaked link can't finish a sign-in later. The callback page posts its
   result only to the app's own origin. */

const modules = import.meta.glob("/convex/**/*.ts");

async function seedFlow(t: ReturnType<typeof convexTest>, createdAt: number) {
  return await t.run(async (ctx) => {
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: "https://mcp.example.com/mcp",
      enabled: true,
      authMode: "oauth",
      headers: [],
      oauth: {
        clientId: "client-1",
        authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: "https://auth.example.com/token",
        connected: false,
      },
      createdAt,
      updatedAt: createdAt,
    });
    const flowId = await ctx.db.insert("mcpOAuthFlows", {
      userId: "bob",
      serverId,
      state: "state-1",
      codeVerifier: "verifier",
      redirectUri: "https://deploy.example.com/mcp/oauth/callback",
      createdAt,
    });
    return { serverId, flowId };
  });
}

describe("OAuth flow lifetime", () => {
  test("a flow inside the hour is found", async () => {
    const t = convexTest(schema, modules);
    const { flowId } = await seedFlow(t, Date.now() - OAUTH_FLOW_TTL_MS + 60_000);
    const found = await t.mutation(internal.mcpOAuthFlow.getFlowAndServer, { state: "state-1" });
    expect(found?.flow._id).toBe(flowId);
  });

  test("a flow older than an hour is refused and deleted", async () => {
    const t = convexTest(schema, modules);
    const { flowId } = await seedFlow(t, Date.now() - OAUTH_FLOW_TTL_MS - 1_000);
    const found = await t.mutation(internal.mcpOAuthFlow.getFlowAndServer, { state: "state-1" });
    expect(found).toBeNull();
    expect(await t.run(async (ctx) => await ctx.db.get(flowId))).toBeNull();
  });

  test("an unknown state is missing", async () => {
    const t = convexTest(schema, modules);
    await seedFlow(t, Date.now());
    expect(
      await t.mutation(internal.mcpOAuthFlow.getFlowAndServer, { state: "other" }),
    ).toBeNull();
  });
});

describe("callback page", () => {
  const saved = process.env.SITE_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = saved;
  });

  test("posts only to the app's own origin", () => {
    process.env.SITE_URL = "https://app.example.com/";
    const html = callbackHtml({ ok: true, name: "Tracker" });
    expect(html).toContain('postMessage({"type":"mcp-oauth","ok":true,"name":"Tracker"},"https://app.example.com")');
    expect(html).not.toContain('"*"');
  });

  test("goes back to Integrations when the sign-in took over the whole tab", () => {
    process.env.SITE_URL = "https://app.example.com";
    expect(callbackHtml({ ok: true })).toContain('var url="https://app.example.com/integrations";');
  });

  test("still escapes provider text", () => {
    process.env.SITE_URL = "https://app.example.com";
    const html = callbackHtml({ ok: false, error: "</script><b>x</b>" });
    expect(html).not.toContain("</script><b>");
    expect(html).toContain("&lt;/script&gt;");
  });
});
