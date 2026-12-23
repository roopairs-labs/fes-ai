import { describe, expect, test } from "bun:test";
import { createConnectorClient, InvalidQueryError } from "../src/search";
import { fixtureTransport, noSleep } from "./fixture-transport";

const client = () => {
  const { transport, seen } = fixtureTransport();
  return { client: createConnectorClient({ transport, sleep: noSleep }), seen };
};

describe("search", () => {
  test("a ZIP fans out to every eligible connector and returns rows within the radius, nearest first", async () => {
    const result = await client().client.search({ zip: "94122", radiusMiles: 50 });
    expect(result.location).toEqual({ lat: 37.7593, lng: -122.4836, zip: "94122" });
    expect(result.sources.map((s) => [s.source, s.status])).toEqual([
      ["cfesa", "ok"],
      ["alto-shaam", "ok"],
      ["true-mfg", "ok"],
      ["pitco", "ok"],
      ["southbend", "ok"],
      ["rational", "ok"],
      ["ice-o-matic", "ok"],
      ["jackson", "ok"],
    ]);
    const counts = Object.fromEntries(
      result.sources.map((s) => [s.source, s.status === "ok" ? s.count : -1]),
    );
    expect(counts).toEqual({
      cfesa: 0,
      "alto-shaam": 7,
      "true-mfg": 3,
      pitco: 2,
      southbend: 3,
      rational: 10,
      "ice-o-matic": 7,
      jackson: 1,
    });
    const distances = result.results.map((r) => r.distanceMiles);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    expect(distances.every((d) => d <= 50)).toBe(true);
    expect(result.results.every((r) => r.evidenceLabel.length > 0 && r.seenAt.length > 0)).toBe(
      true,
    );
  });

  test("a brand narrows to sources that vouch for that brand", async () => {
    const result = await client().client.search({ zip: "94122", brand: "rational" });
    expect(result.sources.filter((s) => s.status === "ok").map((s) => s.source)).toEqual([
      "rational",
    ]);
    expect(result.sources.find((s) => s.source === "cfesa")).toEqual({
      source: "cfesa",
      status: "skipped",
      reason: "does not list brands",
    });
    expect(result.results.every((r) => r.brands.includes("Rational"))).toBe(true);
  });

  test("a kind keeps only that kind", async () => {
    const result = await client().client.search({ zip: "94122", kind: "rep", radiusMiles: 50 });
    expect(result.results.map((r) => [r.source, r.kind])).toEqual([["alto-shaam", "rep"]]);
  });

  test("a coordinate search skips connectors that need a ZIP", async () => {
    const result = await client().client.search({ lat: 37.7593, lng: -122.4836 });
    expect(result.sources.find((s) => s.source === "pitco")).toEqual({
      source: "pitco",
      status: "skipped",
      reason: "needs a ZIP",
    });
  });

  test("one failing source is reported and the rest still answer", async () => {
    const { transport } = fixtureTransport([
      (u) =>
        u.host === "www.truemfg.com" && u.pathname !== "/robots.txt"
          ? new Response("", { status: 500 })
          : null,
    ]);
    const result = await createConnectorClient({ transport, sleep: noSleep }).search({
      zip: "94122",
    });
    expect(result.sources.find((s) => s.source === "true-mfg")?.status).toBe("error");
    expect(result.results.length).toBeGreaterThan(0);
  });

  test("full lists are reused across searches within the cache window", async () => {
    const { client: c, seen } = client();
    await c.search({ zip: "94122" });
    await c.search({ lat: 40.71, lng: -74.0 });
    expect(seen.filter((r) => r.url.pathname.endsWith("/servicepartnerjson.json"))).toHaveLength(1);
    expect(seen.filter((r) => r.url.pathname === "/find-an-agent/")).toHaveLength(1);
  });

  test("rejects a malformed ZIP before any request", async () => {
    const { client: c, seen } = client();
    await expect(c.search({ zip: "9412" })).rejects.toBeInstanceOf(InvalidQueryError);
    expect(seen).toHaveLength(0);
  });
});
