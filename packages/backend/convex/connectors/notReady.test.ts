/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

// Some of Composio's apps only take an OAuth sign-in and have no OAuth app at
// Composio, so nobody can connect them until we register one. `fetch` is a fake
// Composio; no test here reaches the real one.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };

type App = { schemes?: string[]; managed?: string[]; noAuth?: boolean };
const APPS: Record<string, App & { ready: boolean }> = {
  jobber: { schemes: ["OAUTH2"], managed: [], ready: false },
  tumblr: { schemes: ["OAUTH1"], ready: false },
  asana: { schemes: ["OAUTH2"], managed: ["OAUTH2"], ready: true },
  freshdesk: { schemes: ["OAUTH2", "API_KEY"], managed: [], ready: true },
  notion_mcp: { schemes: ["DCR_OAUTH"], managed: [], ready: true },
  hackernews: { schemes: [], noAuth: true, ready: true },
  silent: { ready: true },
};

let asked: string[];

async function fakeComposio(input: RequestInfo | URL): Promise<Response> {
  const path = new URL(String(input)).pathname.replace("/api/v3.1", "");
  asked.push(path);
  const shared = (slug: string) => ({
    slug,
    name: slug,
    no_auth: APPS[slug]!.noAuth ?? false,
    composio_managed_auth_schemes: APPS[slug]!.managed,
  });
  if (path === "/toolkits") {
    return Response.json({
      items: Object.keys(APPS).map((slug) => ({ ...shared(slug), auth_schemes: APPS[slug]!.schemes })),
    });
  }
  if (path.startsWith("/toolkits/")) {
    const slug = path.slice("/toolkits/".length);
    return Response.json({
      ...shared(slug),
      auth_config_details: APPS[slug]!.schemes?.map((mode) => ({ mode })),
    });
  }
  if (path.endsWith("/link")) {
    return Response.json({
      redirect_url: "https://connect.composio.dev/link/ln_1",
      connected_account_id: "ca_1",
    });
  }
  return Response.json({
    session_id: "trs_1",
    mcp: { url: "https://backend.composio.dev/tool_router/trs_1/mcp" },
  });
}

beforeEach(() => {
  asked = [];
  vi.stubEnv("COMPOSIO_API_KEY", "test-key");
  vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
  vi.stubGlobal("fetch", vi.fn(fakeComposio));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const setup = () => convexTest(schema, modules).withIdentity(alice);

test("More apps says which ones can't be connected yet", async () => {
  const found = await setup().action(api.connectors.overview.searchCatalog, { search: "" });
  expect(Object.fromEntries(found.map(({ slug, notReady }) => [slug, !notReady]))).toEqual(
    Object.fromEntries(Object.entries(APPS).map(([slug, { ready }]) => [slug, ready])),
  );
});

test.each(Object.entries(APPS).filter(([, { ready }]) => !ready))(
  "connecting %s is refused in plain words, and nothing is left behind",
  async (toolkit) => {
    const t = setup();
    const refusal: unknown = await t
      .action(api.connectors.flow.connect, { toolkit })
      .then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(ConvexError);
    expect((refusal as ConvexError<string>).data).toBe(`${toolkit} isn't available in FES AI yet.`);
    expect(asked).toEqual([`/toolkits/${toolkit}`]);
    expect(await t.run((ctx) => ctx.db.query("mcpServers").collect())).toEqual([]);
  },
);

test.each(["asana", "freshdesk", "notion_mcp", "silent"])("%s still connects", async (toolkit) => {
  const { redirectUrl } = await setup().action(api.connectors.flow.connect, { toolkit });
  expect(redirectUrl).toBe("https://connect.composio.dev/link/ln_1");
});
