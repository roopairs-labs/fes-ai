import { describe, expect, test } from "bun:test";
import { normalizeAltoShaam, parseAltoShaam } from "../src/connectors/alto-shaam";
import { normalizeCfesa, parseCfesaPage } from "../src/connectors/cfesa";
import { normalizeIceOMatic, parseIceOMatic } from "../src/connectors/ice-o-matic";
import { normalizeJackson, parseJacksonPage } from "../src/connectors/jackson";
import { normalizeRational, parseRational } from "../src/connectors/rational";
import { normalizeTrue, parseTrueStoreSearch } from "../src/connectors/true-mfg";
import { SourceFormatError } from "../src/core/errors";
import { normalizeBullseye } from "../src/connectors/bullseye";
import { getConnector } from "../src/registry";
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

  test("links to the page with the map, not to the data behind it", async () => {
    const rows = normalizeAltoShaam(parseAltoShaam(await json("alto-shaam-getdata.json")), SEEN_AT);
    expect([...new Set(rows.map((r) => r.sourceUrl))]).toEqual(["https://www.alto-shaam.com/en/how-to-buy"]);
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

describe("True", () => {
  test("decodes names and carries True's published program in the label", async () => {
    const rows = normalizeTrue(parseTrueStoreSearch(await json("true-store-search.json")), SEEN_AT);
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

  test("links to the locator's page, not to the search behind it", async () => {
    const { transport } = fixtureTransport();
    const { results } = await createConnectorClient({ transport, sleep: noSleep }).run("true-mfg", { lat: 37.7593, lng: -122.4836 });
    expect([...new Set(results.map((r) => r.sourceUrl))]).toEqual(["https://www.truemfg.com/support/service-locator/"]);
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

describe("Bullseye (Southbend)", () => {
  test("keeps only rows in the Southbend category of the shared Southbend and Crown interface", async () => {
    const { transport, seen } = fixtureTransport();
    const result = await createConnectorClient({ transport, sleep: noSleep }).run("southbend", {
      zip: FIXTURE_ZIP,
      radiusMiles: 50,
    });
    const search = seen.find((r) => r.url.pathname === "/RestSearch.svc/DoSearch2")?.url
      .searchParams;
    expect(search?.get("ClientId")).toBe("7654");
    expect(search?.get("CategoryLimiterIDs")).toBe("109648,109666");
    expect(search?.get("ApiKey")).toBe(REDACTED_KEY);
    expect(result.results.map((r) => r.name).sort()).toEqual(
      ["C & S Food Equipment", "P & D - Nacps", "Pacific Standard Service"].sort(),
    );
    expect(result.results[0]).toMatchObject({
      source: "southbend",
      brands: ["Southbend"],
      evidenceLabel: "Listed by Southbend (Southbend Service Agents)",
      sourceUrl: "https://carter-hoffmann.bullseyelocations.com/pages/SouthbendCrownServiceAgents",
    });
  });

  test("a row only in another brand's category is dropped", () => {
    const southbend = getConnector("southbend");
    expect(southbend.brands).toEqual(["Southbend"]);
    const rows = normalizeBullseye(
      {
        id: "southbend",
        name: "x",
        brand: "Southbend",
        subdomain: "carter-hoffmann",
        interfaceName: "SouthbendCrownServiceAgents",
        pagePath: "pages",
        category: "Southbend Service Agents",
        kind: "service_agent",
        terms: { status: "allowed", checkedOn: "2026-12-23", note: "test" },
      },
      [
        { Id: 1, Name: "Crown Only", CategoryNames: "Crown Service Agents" },
        { Id: 2, Name: "Both", CategoryNames: "Crown Service Agents,Southbend Service Agents" },
      ],
      SEEN_AT,
    );
    expect(rows.map((r) => r.name)).toEqual(["Both"]);
  });
});

describe("Rational", () => {
  test("normalizes the Service Partner file with coordinates and a plain Listed by Rational label", async () => {
    const rows = normalizeRational(
      parseRational(await json("rational-servicepartners-us.json")),
      SEEN_AT,
    );
    expect(rows).toHaveLength(242);
    expect(rows.every((r) => r.lat !== null && r.lng !== null)).toBe(true);
    expect(rows.find((r) => r.name === "Superior Service, Corp.")).toMatchObject({
      kind: "service_agent",
      address: "2460 Toste Rd, Tracy, CA 95377-9484, US",
      lat: 37.7521862,
      phone: "888-888-4121",
      brands: ["Rational"],
      evidenceLabel: "Listed by Rational",
    });
  });

  test("an email in a phone or website field never becomes a phone or a link", () => {
    const [row] = normalizeRational(
      parseRational({
        partner: [
          {
            name: "Mixed Up Fields",
            location: { lat: "37.7", lng: "-122.4" },
            phone: ["(415) 555-0100"],
            servicePhone: "dispatch@example.com",
            url: "office@example.com",
          },
        ],
      }),
      SEEN_AT,
    );
    expect(row).toMatchObject({ phone: "(415) 555-0100", website: null });
  });

  const clientWith = (partner: unknown[]) => {
    const { transport } = fixtureTransport([
      (u) => (u.pathname.endsWith("/servicepartnerjson.json") ? Response.json({ partner }) : null),
    ]);
    return createConnectorClient({ transport, sleep: noSleep });
  };

  test("only partners in the US, Canada and Mexico are near a US location", async () => {
    // On 2026-12-27 Rational's list placed a company in Aichi, Japan, in Northampton, MA. The names are made up.
    const client = clientWith([
      { name: "Aichi Oven Service", country: "JP", location: { lat: "42.32148", lng: "-72.62725" } },
      { name: "Springfield Oven Service", country: "US", location: { lat: "42.1015", lng: "-72.5898" } },
      { name: "Montreal Oven Service", country: "CA", location: { lat: "45.5017", lng: "-73.5673" } },
      { name: "Tijuana Oven Service", country: "MX", location: { lat: "32.5149", lng: "-117.0382" } },
    ]);
    const near = async (lat: number, lng: number) => {
      const { results } = await client.search({ lat, lng, brand: "Rational", radiusMiles: 250 });
      return results.map((row) => row.name);
    };
    const northampton = await near(42.3223, -72.6312);
    const sanDiego = await near(32.7157, -117.1611);
    expect(northampton).toEqual(["Springfield Oven Service", "Montreal Oven Service"]);
    expect(sanDiego).toEqual(["Tijuana Oven Service"]);
  });

  test("a list with nobody in those countries is a failed source, not an empty answer", async () => {
    const client = clientWith([
      { name: "Springfield Oven Service", country: "United States", location: { lat: "42.1015", lng: "-72.5898" } },
    ]);
    const { sources } = await client.search({ lat: 42.3223, lng: -72.6312, brand: "Rational" });
    expect(sources.find((s) => s.source === "rational")?.status).toBe("error");
  });
});

describe("Ice-O-Matic", () => {
  test("unwraps the widget's JSONP and lists every store as an Ice-O-Matic service agent", async () => {
    const rows = normalizeIceOMatic(parseIceOMatic(await fixture("ice-o-matic-stores.js")), SEEN_AT);
    expect(rows).toHaveLength(663);
    expect(rows[0]).toMatchObject({
      name: "2-H Refrigeration",
      address: "901 N Broadway Street, Cleveland, OK, 74020",
      lat: 36.3172646,
      lng: -96.4638547,
      phone: "918-358-5731",
      evidenceLabel: "Listed by Ice-O-Matic",
      sourceUrl: "https://iceomatic.com/find-a-service-technician/",
    });
  });

  test("a response without a store list fails loudly", () => {
    expect(() => parseIceOMatic('slw({"settings":{}})')).toThrow(SourceFormatError);
  });
});

describe("Jackson", () => {
  test("reads the markers[] literals and keeps named service agents only", async () => {
    const html = await fixture("jackson-find-an-agent.html");
    expect(parseJacksonPage(html)).toHaveLength(227);
    const rows = normalizeJackson(parseJacksonPage(html), SEEN_AT);
    // 67 markers publish no company name or title; a name is never made up for them.
    expect(rows).toHaveLength(160);
    expect(rows[0]).toMatchObject({
      name: "Montana Food Equipment",
      address: "2209 Airport Rd., Helena, MT 59601",
      lat: 46.60149095708472,
      phone: "406.227.5917",
      website: "https://montanafoodequipment.com/",
      brands: ["Jackson"],
      evidenceLabel: "Listed by Jackson",
    });
  });

  test("a page without markers is a format error", () => {
    expect(() => parseJacksonPage("<html></html>")).toThrow(SourceFormatError);
  });
});
