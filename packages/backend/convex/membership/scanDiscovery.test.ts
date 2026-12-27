/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Console > integration form > Scan tools starts a sign-in from what the MCP
   server says about itself. The servers here are fakes. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const MCP_URL = "https://mcp.example.com/mcp";
const AUTH = "https://auth.example.com";

let resource: string;
let registered: number;

async function start() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme Kitchens",
      ownerUserId: "olivia",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
  const result = await t
    .withIdentity(BOB)
    .action(api.integrationScan.startScanOAuth, { url: MCP_URL })
    .catch((error: unknown) => error as Error);
  const flows = await t.run(async (ctx) => await ctx.db.query("integrationScanFlows").collect());
  return { result, flows };
}

beforeEach(() => {
  registered = 0;
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://mcp.example.com/.well-known/oauth-protected-resource/mcp") {
      return Response.json({ resource, authorization_servers: [AUTH] });
    }
    if (url === `${AUTH}/.well-known/oauth-authorization-server`) {
      return Response.json({
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        registration_endpoint: `${AUTH}/register`,
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (url === `${AUTH}/register`) {
      registered += 1;
      return Response.json({ client_id: "client-1" }, { status: 201 });
    }
    return new Response("not found", { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a scan's sign-in starts for a server that names itself", async () => {
  resource = MCP_URL;
  const { result, flows } = await start();
  expect(result).toMatchObject({ authorizationUrl: expect.stringContaining(`${AUTH}/authorize`) });
  expect(flows).toMatchObject([
    { url: MCP_URL, resource: MCP_URL, issuer: AUTH, returnsIssuer: true, status: "pending" },
  ]);
});

test("a scan's sign-in doesn't start for a server that names another one", async () => {
  resource = "https://api.other-service.example/";
  const { result, flows } = await start();
  expect(result).toBeInstanceOf(Error);
  expect(registered).toBe(0);
  expect(flows).toEqual([]);
});
