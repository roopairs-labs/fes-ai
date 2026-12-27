import { describe, expect, test } from "bun:test";

import { checkPlaceConflict, conflictForModel } from "../convex/fes/placeCheck";
import {
  createLocatorTool,
  LOCATOR_TOOL_DESCRIPTION,
  type LocatorDeps,
  type LocatorPhaseWrite,
} from "../convex/fes/locator";
import { createFesTools, type FesPhaseWrite } from "../convex/fes/tools";

type Row = { name: string; admin1: string; latitude: number; longitude: number; postcodes?: string[] };

const GEO: Record<string, Row[]> = {
  "11211": [{ name: "Brooklyn", admin1: "New York", latitude: 40.65, longitude: -73.95, postcodes: ["11211"] }],
  Buffalo: [
    { name: "Buffalo", admin1: "New York", latitude: 42.886, longitude: -78.878 },
    { name: "Buffalo", admin1: "Minnesota", latitude: 45.17, longitude: -93.87 },
  ],
  "94538": [{ name: "Fremont", admin1: "California", latitude: 37.548, longitude: -121.988, postcodes: ["94538"] }],
  Fremont: [{ name: "Fremont", admin1: "California", latitude: 37.548, longitude: -121.988, postcodes: ["94536", "94538"] }],
  Newark: [{ name: "Newark", admin1: "California", latitude: 37.52, longitude: -122.04 }],
  "04101": [{ name: "Portland", admin1: "Maine", latitude: 43.661, longitude: -70.255, postcodes: ["04101"] }],
  Portland: [
    { name: "Portland", admin1: "Oregon", latitude: 45.523, longitude: -122.676 },
    { name: "Portland", admin1: "Maine", latitude: 43.661, longitude: -70.255 },
  ],
};

const fakeFetch = (async (url: string) => {
  const name = new URL(url).searchParams.get("name") ?? "";
  return new Response(JSON.stringify({ results: GEO[name] ?? [] }));
}) as unknown as typeof fetch;

test("Buffalo, NY with ZIP 11211 (Brooklyn) is a conflict to ask about", async () => {
  const check = await checkPlaceConflict({ zip: "11211", place: "Buffalo, NY" }, { fetch: fakeFetch });
  expect(check.conflict).toBe(true);
  if (!check.conflict) return;
  expect(check.zipLabel).toBe("Brooklyn, NY");
  expect(check.placeLabel).toBe("Buffalo, NY");
  expect(check.miles).toBeGreaterThan(250);
  const text = conflictForModel(check);
  expect(text).toMatch(/ask/i);
  expect(text).toMatch(/Buffalo, NY/);
  expect(text).toMatch(/Brooklyn, NY/);
});

test("a ZIP inside the named city, or a next-door one, is not a conflict", async () => {
  expect((await checkPlaceConflict({ zip: "94538", place: "Fremont, CA" }, { fetch: fakeFetch })).conflict).toBe(false);
  expect((await checkPlaceConflict({ zip: "94538", place: "Newark, CA" }, { fetch: fakeFetch })).conflict).toBe(false);
});

test("a city named without its state is any city of that name", async () => {
  expect((await checkPlaceConflict({ zip: "04101", place: "Portland" }, { fetch: fakeFetch })).conflict).toBe(false);
  expect((await checkPlaceConflict({ zip: "04101", place: "Portland, OR" }, { fetch: fakeFetch })).conflict).toBe(true);
  const nowhereNear = await checkPlaceConflict({ zip: "11211", place: "Buffalo" }, { fetch: fakeFetch });
  expect(nowhereNear).toMatchObject({ conflict: true, placeLabel: "Buffalo, NY" });
});

test("an unknown place or a geocoder failure never blocks the search", async () => {
  expect((await checkPlaceConflict({ zip: "94538", place: "Nowhere, ZZ" }, { fetch: fakeFetch })).conflict).toBe(false);
  const broken = (async () => {
    throw new Error("down");
  }) as unknown as typeof fetch;
  expect((await checkPlaceConflict({ zip: "11211", place: "Buffalo, NY" }, { fetch: broken })).conflict).toBe(false);
});

test("the directory tool asks instead of searching when city and ZIP disagree", async () => {
  const calls: string[] = [];
  const writes: FesPhaseWrite[] = [];
  const tools = createFesTools({
    client: {
      call: async (name: string) => {
        calls.push(name);
        return { results: [], notes: [], hasMore: false };
      },
    } as never,
    onPhase: async (write) => {
      writes.push(write);
    },
    geo: { fetch: fakeFetch },
  });
  const text = await tools.search_companies.execute!(
    { query: "Hobart mixer", zip: "11211", place: "Buffalo, NY" },
    { toolCallId: "t1", messages: [] } as never,
  );
  expect(calls).toEqual([]);
  expect(String(text)).toMatch(/ask/i);
  expect(writes).toEqual([{ kind: "fes_listings", toolCallId: "t1", skipped: true }]);
});

/* Review: serverArgs stripped `place` from every tool without `near`, so
   check_coverage({ slug, place }) reached the server with no place at all.
   Only nearby takes the ZIP alone. */
function recordingTools() {
  const sent: Array<{ name: string; args: Record<string, unknown> }> = [];
  const tools = createFesTools({
    client: {
      call: async (name: string, args: Record<string, unknown>) => {
        sent.push({ name, args });
        return { results: [], notes: [], hasMore: false };
      },
    } as never,
    onPhase: async () => {},
    geo: { fetch: fakeFetch },
  });
  return { tools, sent };
}

test("check_coverage forwards the place to the server", async () => {
  const { tools, sent } = recordingTools();
  await tools.check_coverage.execute!(
    { slug: "acme-refrigeration", place: "Fresno, CA" },
    { toolCallId: "c1", messages: [] } as never,
  );
  expect(sent).toEqual([{ name: "check_coverage", args: { slug: "acme-refrigeration", place: "Fresno, CA" } }]);
});

test("check_coverage with a matching ZIP and place forwards both", async () => {
  const { tools, sent } = recordingTools();
  await tools.check_coverage.execute!(
    { slug: "acme-refrigeration", zip: "94538", place: "Fremont, CA" },
    { toolCallId: "c2", messages: [] } as never,
  );
  expect(sent[0]?.args).toEqual({ slug: "acme-refrigeration", zip: "94538", place: "Fremont, CA" });
});

test("nearby still sends the ZIP alone", async () => {
  const { tools, sent } = recordingTools();
  await tools.nearby.execute!(
    { zip: "94538", place: "Fremont, CA" },
    { toolCallId: "n1", messages: [] } as never,
  );
  expect(sent[0]?.name).toBe("nearby");
  expect(sent[0]?.args).toEqual({ zip: "94538" });
});

/* Review: the manufacturer locator used the ZIP and ignored the city, so
   "Buffalo, NY 11211" searched Brooklyn without asking. It now runs the same
   city-vs-ZIP gate as the directory tools. */
describe("manufacturer locator city vs ZIP", () => {
  function locatorHarness(geoFetch: typeof fetch) {
    const sent: string[] = [];
    const writes: LocatorPhaseWrite[] = [];
    const deps: LocatorDeps = {
      store: { get: async () => undefined, set: async () => {} },
      claimHostSend: async () => 0,
      sleep: async () => {},
      transport: async (url) => {
        sent.push(url);
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      },
    };
    const tool = createLocatorTool({ deps, onPhase: async (w) => void writes.push(w), geo: { fetch: geoFetch } });
    const call = async (input: Record<string, unknown>, id: string) =>
      String(await tool.execute!(input, { toolCallId: id, messages: [] } as never));
    return { sent, writes, call };
  }

  test("Buffalo, NY with ZIP 11211 asks instead of searching", async () => {
    const { sent, writes, call } = locatorHarness(fakeFetch);
    const text = await call({ brand: "True", zip: "11211", place: "Buffalo, NY" }, "l1");
    expect(sent).toEqual([]);
    expect(text).toMatch(/Location conflict/);
    expect(text).toMatch(/ask/i);
    expect(writes).toEqual([{ kind: "fes_locator", toolCallId: "l1", skipped: true }]);
  });

  test("a geocoder failure never blocks the locator", async () => {
    const broken = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    const { writes, call } = locatorHarness(broken);
    const text = await call({ brand: "True", zip: "11211", place: "Buffalo, NY" }, "l2");
    expect(text).not.toMatch(/Location conflict/);
    expect(writes.some((w) => "skipped" in w)).toBe(false);
  });

  test("the directory tools and the locator share one validator", async () => {
    const read = (file: string) => Bun.file(new URL(`../convex/fes/${file}`, import.meta.url)).text();
    for (const file of ["tools.ts", "locator.ts"]) {
      const source = await read(file);
      expect(source).toContain("placeConflictNotice(");
      expect(source).not.toContain("checkPlaceConflict(");
    }
  });

  test("the locator schema tells the model to pass the city with the ZIP", () => {
    expect(LOCATOR_TOOL_DESCRIPTION).not.toMatch(/a ZIP \(or a city and state\)/);
    expect(LOCATOR_TOOL_DESCRIPTION).toMatch(/both/i);
  });
});
