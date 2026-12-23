import { expect, test } from "bun:test";

import { checkPlaceConflict, conflictForModel } from "../convex/fes/placeCheck";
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
