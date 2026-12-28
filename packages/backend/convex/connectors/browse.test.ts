/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import type { CatalogCategory } from "./categories";

// People browse and search Composio's whole catalog from our own copy of it.
// `fetch` is a fake Composio; no test here reaches the real one.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };
const DAY = 24 * 60 * 60 * 1000;

type App = { slug: string; name?: string; about?: string; tags?: string[]; schemes?: string[]; managed?: string[] };

/** What Composio has, most used first. */
let catalog: App[];
let composioUp: boolean;
let listed: URL[];
/** From this app on, Composio answers with no list at all. */
let brokenFrom: number | null;

const item = ({ slug, name, about, tags = [], schemes = ["API_KEY"], managed = [] }: App) => ({
  slug,
  name: name ?? slug,
  no_auth: schemes.includes("NO_AUTH"),
  auth_schemes: schemes,
  composio_managed_auth_schemes: managed,
  meta: { description: about ?? "", logo: `https://logos.test/${slug}`, categories: tags.map((id) => ({ id, name: id })) },
});

/** Two apps in each answer, whatever was asked for. */
async function fakeComposio(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input));
  if (!composioUp) return Response.json({}, { status: 503 });
  if (url.pathname.endsWith("/toolkits")) {
    listed.push(url);
    const from = Number(url.searchParams.get("cursor") ?? 0);
    if (brokenFrom !== null && from >= brokenFrom) return Response.json({});
    const more = from + 2 < catalog.length;
    return Response.json({ items: catalog.slice(from, from + 2).map(item), next_cursor: more ? String(from + 2) : null });
  }
  if (url.pathname.includes("/toolkits/")) {
    const app = catalog.find(({ slug }) => url.pathname.endsWith(`/${slug}`));
    return app ? Response.json(item(app)) : Response.json({}, { status: 404 });
  }
  if (url.pathname.endsWith("/link")) {
    return Response.json({ redirect_url: "https://connect.composio.dev/link/ln_1", connected_account_id: "ca_1" });
  }
  return Response.json({ session_id: "trs_1", mcp: { url: "https://backend.composio.dev/tool_router/trs_1/mcp" } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("COMPOSIO_API_KEY", "test-key");
  vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
  vi.stubGlobal("fetch", vi.fn(fakeComposio));
  composioUp = true;
  listed = [];
  brokenFrom = null;
  catalog = [
    { slug: "gmail", name: "Gmail", about: "Email from Google.", tags: ["email"], schemes: ["OAUTH2"], managed: ["OAUTH2"] },
    { slug: "composio", schemes: ["NO_AUTH"] },
    { slug: "square", name: "Square", about: "Take payments.", tags: ["payment-processing", "commerce"], schemes: ["OAUTH2"], managed: ["OAUTH2"] },
    { slug: "stripe", name: "Stripe", about: "Payments for the internet.", tags: ["payment-processing"] },
    { slug: "linear_mcp", name: "Linear", tags: ["model-context-protocol"], schemes: ["DCR_OAUTH"] },
    { slug: "jobber", name: "Jobber", tags: ["crm"], schemes: ["OAUTH2"] },
  ];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const save = (t: T) => t.action(internal.connectors.sync.syncCatalog, {});
const pageOf = (t: T, category?: CatalogCategory, numItems = 60, cursor: string | null = null) =>
  t.withIdentity(alice).query(api.connectors.browse.page, { category, paginationOpts: { numItems, cursor } });
const slugs = async (t: T, category?: CatalogCategory) => (await pageOf(t, category)).page.map(({ slug }) => slug);
const find = async (t: T, search: string) =>
  (await t.withIdentity(alice).query(api.connectors.browse.search, { search })).map(({ slug }) => slug);
const connect = (t: T, toolkit: string) => t.withIdentity(alice).action(api.connectors.flow.connect, { toolkit });

describe("browsing", () => {
  test("every app is there, most used first, however many answers it takes", async () => {
    const t = setup();
    expect(await save(t)).toEqual({ synced: 6 });
    expect(listed.map((url) => url.searchParams.get("cursor"))).toEqual([null, "2", "4"]);
    expect(await slugs(t)).toEqual(["gmail", "square", "stripe", "linear_mcp", "jobber"]);
  });

  test("a category has its own apps in the same order, and an app can be in two", async () => {
    const t = setup();
    await save(t);
    expect(await slugs(t, "Finance & Accounting")).toEqual(["square", "stripe"]);
    expect(await slugs(t, "E-commerce")).toEqual(["square"]);
    expect(await slugs(t, "Social Media")).toEqual([]);
  });

  test("it comes a page at a time", async () => {
    const t = setup();
    await save(t);
    const first = await pageOf(t, undefined, 2);
    expect(first.page.map(({ slug }) => slug)).toEqual(["gmail", "square"]);
    const next = await pageOf(t, undefined, 60, first.continueCursor);
    expect(next.page.map(({ slug }) => slug)).toEqual(["stripe", "linear_mcp", "jobber"]);
    expect(next.isDone).toBe(true);
  });

  test("each card says how people connect the app", async () => {
    const t = setup();
    await save(t);
    const cards = (await pageOf(t)).page;
    expect(Object.fromEntries(cards.map(({ slug, signIn, notReady }) => [slug, notReady ? "not yet" : signIn]))).toEqual({
      gmail: "OAuth",
      square: "OAuth",
      stripe: "API key",
      linear_mcp: "OAuth",
      jobber: "not yet",
    });
  });

  test("nobody browses it signed out", async () => {
    const t = setup();
    await save(t);
    await expect(t.query(api.connectors.browse.page, { paginationOpts: { numItems: 5, cursor: null } })).rejects.toThrow();
    await expect(t.query(api.connectors.browse.search, { search: "gmail" })).rejects.toThrow();
  });
});

describe("searching", () => {
  test("names come before descriptions, and an exact name before a longer one", async () => {
    catalog = [
      { slug: "square_payments", name: "Square Payments" },
      { slug: "till", name: "Till", about: "Works with Square." },
      { slug: "square", name: "Square" },
    ];
    const t = setup();
    await save(t);
    expect(await find(t, " Square ")).toEqual(["square", "square_payments", "till"]);
  });

  test("an app that is left out isn't found, and an empty box finds nothing", async () => {
    const t = setup();
    await save(t);
    expect(await find(t, "composio")).toEqual([]);
    expect(await find(t, "  ")).toEqual([]);
  });

  test("a page opened before this release gets the same apps, and Composio isn't asked", async () => {
    const t = setup();
    await save(t);
    const asked = listed.length;
    const old = (search: string) => t.withIdentity(alice).action(api.connectors.overview.searchCatalog, { search });
    expect((await old("")).map(({ slug }) => slug)).toEqual(["gmail", "square", "stripe", "linear_mcp", "jobber"]);
    expect((await old("strip")).map(({ slug }) => slug)).toEqual(["stripe"]);
    expect(listed).toHaveLength(asked);
  });
});

describe("keeping it fresh", () => {
  test("a new order, new apps and apps that are gone all show the next day", async () => {
    const t = setup();
    await save(t);
    catalog = [
      { slug: "square", name: "Square", tags: ["commerce"] },
      { slug: "newcomer", name: "Newcomer", tags: ["crm"] },
      { slug: "gmail", name: "Gmail", tags: ["email"] },
    ];
    vi.advanceTimersByTime(DAY);
    await save(t);
    expect(await slugs(t)).toEqual(["square", "newcomer", "gmail"]);
    expect(await slugs(t, "Finance & Accounting")).toEqual([]);
    expect(await slugs(t, "CRM")).toEqual(["newcomer"]);
    expect(await find(t, "stripe")).toEqual([]);
  });

  test("while Composio is down, or lists nothing, the copy stays", async () => {
    const t = setup();
    await save(t);
    const before = await slugs(t);
    vi.advanceTimersByTime(DAY);
    composioUp = false;
    expect(await save(t)).toEqual({ synced: 0 });
    vi.advanceTimersByTime(DAY);
    composioUp = true;
    catalog = [];
    expect(await save(t)).toEqual({ synced: 0 });
    expect(await slugs(t)).toEqual(before);
  });

  test("an answer with no list in it, halfway through, isn't the end of the catalog", async () => {
    const t = setup();
    await save(t);
    const before = await slugs(t);
    vi.advanceTimersByTime(DAY);
    brokenFrom = 2;
    expect(await save(t)).toEqual({ synced: 0 });
    expect(await slugs(t)).toEqual(before);
  });

  test("opening the page saves it once a day, and the first visit doesn't wait for the night", async () => {
    const t = setup();
    const visit = () => t.withIdentity(alice).action(api.connectors.sync.refreshIfStale, {});
    await visit();
    expect(await slugs(t)).toHaveLength(5);
    const asked = listed.length;
    await visit();
    expect(listed).toHaveLength(asked);
    vi.advanceTimersByTime(DAY);
    await visit();
    expect(listed).toHaveLength(asked * 2);
  });
});

describe("connecting", () => {
  test("an app nobody here has looked at connects", async () => {
    const t = setup();
    await save(t);
    await expect(connect(t, "stripe")).resolves.toMatchObject({ redirectUrl: "https://connect.composio.dev/link/ln_1" });
  });

  test.each(["composio", "jobber"])("%s is refused, though we have it saved", async (toolkit) => {
    const t = setup();
    await save(t);
    await expect(connect(t, toolkit)).rejects.toThrow("isn't available in FES AI yet.");
    expect(await t.run((ctx) => ctx.db.query("mcpServers").collect())).toEqual([]);
  });

  test.each(["composio", "google_maps"])("%s is refused before anything is saved too", async (toolkit) => {
    catalog.push({ slug: "google_maps", schemes: ["OAUTH2", "API_KEY"], managed: ["OAUTH2"] });
    await expect(connect(setup(), toolkit)).rejects.toThrow("isn't available in FES AI yet.");
  });
});
