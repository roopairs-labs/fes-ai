import { describe, expect, test } from "bun:test";
import { normalizeAltoShaam, parseAltoShaam } from "../src/connectors/alto-shaam";
import { normalizeCfesa, parseCfesaPage } from "../src/connectors/cfesa";
import { normalizeHobart, parseHobartPage, parseHobartZipSearch } from "../src/connectors/hobart";
import { normalizeHoshizaki, parseHoshizakiPage } from "../src/connectors/hoshizaki";
import { normalizeTrue, parseTrueStoreSearch } from "../src/connectors/true-mfg";
import { SourceFormatError } from "../src/core/errors";
import { createConnectorClient } from "../src/search";
import type { Listing } from "../src/types";
import { FIXTURE_ZIP, REDACTED_KEY } from "./fixture-constants";
import { fixture, fixtureTransport, noSleep } from "./fixture-transport";

const SEEN_AT = "2026-12-22T00:00:00.000Z";
const countBy = (rows: Listing[]) =>
  rows.reduce<Record<string, number>>(
    (acc, r) => ({ ...acc, [r.kind]: (acc[r.kind] ?? 0) + 1 }),
    {},
  );
const json = async (name: string) => JSON.parse(await fixture(name)) as unknown;

describe("CFESA", () => {
  test("normalizes every published listing on the page as a CFESA member service agent", async () => {
    const rows = normalizeCfesa(parseCfesaPage(await json("cfesa-listings-page1.json")), SEEN_AT);
    expect(rows).toHaveLength(100);
    const pappas = rows.find((r) => r.name === "Pappas Parts and Service Inc");
    expect(pappas).toMatchObject({
      kind: "service_agent",
      address: "86029 Sinatra St, Yulee, FL 32097, USA",
      lat: 30.618081,
      phone: "904-649-5702",
      website: "http://www.pappaspartsandservice.com/",
      sourceUrl: "https://cfesa.com/directory/pappas-parts-and-service-inc/",
      evidenceLabel: "CFESA member",
      brands: [],
    });
  });

  test("pages until a short page and stops", async () => {
    const { transport, seen } = fixtureTransport();
    const client = createConnectorClient({ transport, sleep: noSleep });
    await client.run("cfesa", { lat: 30.6, lng: -81.6, radiusMiles: 10 });
    const pages = seen
      .filter((r) => r.url.pathname.endsWith("/listings"))
      .map((r) => r.url.searchParams.get("page"));
    expect(pages).toEqual(["1", "2"]);
  });

  test("a changed response shape fails loudly at the boundary", () => {
    expect(() => parseCfesaPage([{ id: "x" }])).toThrow(SourceFormatError);
  });
});

describe("Hobart", () => {
  test("splits the embedded list by Hobart's own location types", async () => {
    const rows = normalizeHobart(
      parseHobartPage(await fixture("hobart-locations.html")),
      SEEN_AT,
      null,
    );
    expect(rows).toHaveLength(856);
    expect(countBy(rows)).toEqual({ corporate: 35, dealer: 680, parts: 89, service_agent: 52 });
    expect(rows.every((r) => r.brands.join() === "Hobart")).toBe(true);
  });

  test("labels the location Hobart's ZIP search names as nearest", async () => {
    const nearest = parseHobartZipSearch(await json("hobart-zipsearch.json"));
    expect(nearest.nearestIds).toEqual(["1815"]);
    const rows = normalizeHobart(parseHobartPage(await fixture("hobart-locations.html")), SEEN_AT, {
      zip: FIXTURE_ZIP,
      ids: nearest.nearestIds,
    });
    const bayArea = rows.find((r) => r.name === "Hobart Service Bay Area");
    expect(bayArea?.evidenceLabel).toBe(
      "Listed by Hobart (Parts Locations, Hobart's nearest location for 94122)",
    );
    expect(bayArea?.address).not.toContain("<br");
    expect(rows.filter((r) => r.evidenceLabel.includes("nearest"))).toHaveLength(1);
  });

  test("a page without the settings script is a format error", () => {
    expect(() => parseHobartPage("<html></html>")).toThrow(SourceFormatError);
  });
});

describe("Alto-Shaam", () => {
  test("one call yields service agents, dealers and reps", async () => {
    const rows = normalizeAltoShaam(parseAltoShaam(await json("alto-shaam-getdata.json")), SEEN_AT);
    expect(countBy(rows)).toEqual({ service_agent: 337, dealer: 198, rep: 43 });
    expect(rows.find((r) => r.name === "1-2-3 Equipment Solutions")).toMatchObject({
      address: "11930 Centre Street, Chester",
      phone: "(888) 655-3678",
      website: null,
      evidenceLabel: "Listed by Alto-Shaam (Service Agent)",
    });
  });

  test("sends the page's POST with the XHR header", async () => {
    const { transport, seen } = fixtureTransport();
    await createConnectorClient({ transport, sleep: noSleep }).run("alto-shaam", {
      lat: 37.76,
      lng: -122.48,
    });
    const call = seen.find((r) => r.url.pathname === "/en-US/RsdListing/GetData");
    expect(call?.method).toBe("POST");
    expect(call?.headers.get("x-requested-with")).toBe("XMLHttpRequest");
  });
});

describe("Hoshizaki", () => {
  test("keeps commercial reps, drops residential-only ones, and keeps the preferred flag", async () => {
    const rows = normalizeHoshizaki(
      parseHoshizakiPage(await fixture("hoshizaki-locator.html")),
      SEEN_AT,
    );
    expect(rows).toHaveLength(1241 - 15);
    expect(rows.some((r) => r.evidenceLabel.includes("Residential Only"))).toBe(false);
    expect(rows.filter((r) => r.evidenceLabel.includes("preferred rep")).length).toBeGreaterThan(0);
    const dm = rows.find((r) => r.name === "DM Air Conditioning & Refrigeration");
    expect(dm).toMatchObject({
      address: "74-4903 Mamalahoa Hwy, Holualoa, HI 96725, USA",
      evidenceLabel: "Listed by Hoshizaki (Commercial & Residential)",
      lat: 19.79929,
      lng: -155.90363,
    });
  });
});

describe("True", () => {
  test("decodes names and carries True's published program in the label", async () => {
    const rows = normalizeTrue(
      parseTrueStoreSearch(await json("true-store-search.json")),
      SEEN_AT,
      "https://example.test",
    );
    expect(rows.map((r) => r.name)).toEqual([
      "Apex Ref. Corp. DBA PELCO Distributor/Sales & Service",
      "East Bay Refrigeration (Hayward)",
      "Ice Machine Rentals",
    ]);
    expect(rows[0]).toMatchObject({
      address: "2430 Sprig Court Suite #E & #F, Concord, CA 94520",
      evidenceLabel: "Listed by True (Ice Preferred)",
    });
  });

  test("asks the locator for the search point and radius in miles", async () => {
    const { transport, seen } = fixtureTransport();
    await createConnectorClient({ transport, sleep: noSleep }).run("true-mfg", {
      lat: 37.7593,
      lng: -122.4836,
      radiusMiles: 30,
    });
    const params = seen.find((r) => r.url.pathname === "/wp-admin/admin-ajax.php")?.url
      .searchParams;
    expect(params?.get("lat")).toBe("37.7593");
    expect(params?.get("lng")).toBe("-122.4836");
    expect(params?.get("search_radius")).toBe("30");
    expect(params?.get("distance_unit")).toBe("mi");
  });
});

describe("Bullseye (Pitco)", () => {
  test("reads the search key from the live config at runtime and sends it with the ZIP", async () => {
    const { transport, seen } = fixtureTransport();
    const result = await createConnectorClient({ transport, sleep: noSleep }).run("pitco", {
      zip: FIXTURE_ZIP,
      radiusMiles: 250,
    });
    const search = seen.find((r) => r.url.pathname === "/RestSearch.svc/DoSearch2")?.url
      .searchParams;
    expect(search?.get("ApiKey")).toBe(REDACTED_KEY);
    expect(search?.get("ClientId")).toBe("7511");
    expect(search?.get("postalCode")).toBe(FIXTURE_ZIP);
    expect(search?.get("CategoryLimiterIDs")).toBe("104503");
    expect(result.results[0]).toMatchObject({
      name: "P & D Appliance",
      source: "pitco",
      brands: ["Pitco"],
      evidenceLabel: "Listed by Pitco (Pitco Service)",
      sourceUrl: "https://southbendnc.bullseyelocations.com/local/PitcoServiceLocator",
    });
  });

  test("the config is fetched once per client, not once per search", async () => {
    const { transport, seen } = fixtureTransport();
    const client = createConnectorClient({ transport, sleep: noSleep });
    await client.run("pitco", { zip: FIXTURE_ZIP });
    await client.run("pitco", { zip: FIXTURE_ZIP });
    expect(seen.filter((r) => r.url.pathname.endsWith("GetInterfaceConfiguration"))).toHaveLength(
      1,
    );
    expect(seen.filter((r) => r.url.pathname.endsWith("DoSearch2"))).toHaveLength(2);
  });
});
