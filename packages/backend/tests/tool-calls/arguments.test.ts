import { describe, expect, test } from "bun:test";

import type { FesToolName } from "../../convex/fes/schemas";
import { cardsOf, CONTRACT_CATEGORIES, contractDefaults, recordedDirectory } from "./replay";

/* The JSON schema a tool advertises is only a hint: the AI SDK hands `execute`
   whatever JSON the model wrote. These run the arguments models get wrong
   against the recorded directory and the published contract. */

type Input = Record<string, unknown>;

const HOBART = { brand: "Hobart", zip: "94539" };
/* docs/fes/mcp-transcripts/06-find_by_brand.md, sorted by hand on `miles`:
   10.7, 12.8, 61.3, 80.2, 84.1. The directory itself lists 80.2 and 683.5 first. */
const NEAREST_HOBART = [
  "bay-master-appliance-services",
  "cal-west-service-inc",
  "hobart-sales-and-service-traboh-inc",
  "premier-marketing-group",
  "golden-state-equipment-repair",
];

describe("a ZIP the model wrote another way", () => {
  test.each<[string, Input]>([
    ["as a number", { zip: 94539 }],
    ["as ZIP+4", { zip: "94539-1234" }],
    ["with stray spaces", { zip: " 94539 " }],
    ["nested in near", { near: { zip: "94539" } }],
    ["nested in near as a number", { near: { zip: 94539 } }],
    ["as near itself", { near: "94539" }],
    ["at the end of the place", { place: "Fremont, CA 94539" }],
    ["beside a city that isn't text", { zip: "94539", place: { city: "Fremont", state: "CA" } }],
  ])("%s still ranks brand results nearest first", async (_label, where) => {
    const { run, requests, onScreen } = recordedDirectory();
    await run("find_by_brand", { brand: "Hobart", ...where, limit: 5 });

    expect(requests).toEqual([
      { tool: "find_by_brand", args: { brand: "Hobart", near: { zip: "94539" }, limit: 25 } },
    ]);
    const [shown] = onScreen();
    expect(cardsOf(shown).map((card) => card.slug)).toEqual(NEAREST_HOBART);
    // The Request service form fills its ZIP from the saved input.
    expect(shown).toMatchObject({ input: { zip: "94539" } });
  });

  test.each<[FesToolName, Input]>([
    ["search_companies", { query: "ice" }],
    ["nearby", {}],
    ["check_coverage", { slug: "united-service-technologies-inc" }],
    ["compare_companies", { slugs: ["united-service-technologies-inc", "east-bay-refrigeration"] }],
  ])("%s takes a ZIP sent as a number", async (tool, input) => {
    const { run, requests, onScreen } = recordedDirectory();
    await run(tool, { ...input, zip: 94539 });
    expect(JSON.stringify(requests)).toContain('"zip":"94539"');
    expect(onScreen()).toMatchObject([{ tool }]);
  });

  test("a number can't hold the leading zero of a New England ZIP, so it is put back", async () => {
    const { run, requests } = recordedDirectory();
    await run("nearby", { zip: 2134 });
    expect(requests[0].args).toEqual({ zip: "02134" });
  });

  test.each<Input>([{ zip: 11211, place: "Buffalo, NY" }, { place: "Buffalo, NY 11211" }])(
    "%j is still checked against the city",
    async (where) => {
      const { run, requests, onScreen } = recordedDirectory({ geo });
      const text = await run("find_by_brand", { brand: "Hobart", ...where });
      expect(text).toContain("Location conflict");
      expect(requests).toEqual([]);
      expect(onScreen()).toEqual([]);
    },
  );

  test.each(["Portland 04101", "Buffalo, Portland, ME 04101"])(
    "%s is searched from its ZIP, with no guess at the city",
    async (place) => {
      const { run, requests } = recordedDirectory({ geo });
      await run("search_companies", { query: "ice", place });
      expect(requests).toEqual([{ tool: "search_companies", args: { query: "ice", near: { zip: "04101" } } }]);
    },
  );
});

/** A geocoder that knows one place by each name. */
const geo = (async (url: string) => {
  const rows: Record<string, object> = {
    "11211": { name: "Brooklyn", admin1: "New York", latitude: 40.65, longitude: -73.95 },
    Buffalo: { name: "Buffalo", admin1: "New York", latitude: 42.886, longitude: -78.878 },
    "04101": { name: "Portland", admin1: "Maine", latitude: 43.661, longitude: -70.255 },
    Portland: { name: "Portland", admin1: "Oregon", latitude: 45.523, longitude: -122.676 },
  };
  return Response.json({ results: [rows[new URL(url).searchParams.get("name") ?? ""]] });
}) as unknown as typeof fetch;

describe("a brand lookup with a city and no ZIP", () => {
  /* The directory cuts a brand's list at 25 with the brand's own listings
     first, so companies in other states can push the local ones off it. */
  test("lists the city's own companies first, from its state only, however long the brand's list is", async () => {
    const { run, requests, onScreen } = recordedDirectory({ listedInTexas: 30 });
    const text = await run("find_by_brand", { brand: "Hobart", place: "San Diego, CA" });

    // The directory's brand lookup takes a ZIP or a state, never a city.
    expect(requests).toEqual([{ tool: "find_by_brand", args: { brand: "Hobart", state: "CA", limit: 25 } }]);
    const places = cardsOf(onScreen()[0]).map((card) => card.place);
    expect(places).toHaveLength(17);
    expect(places.slice(0, 2)).toEqual(["San Diego, CA", "San Diego, CA"]);
    expect(places.every((place) => place?.endsWith(", CA"))).toBe(true);

    const note = "Only companies in California, not sorted by distance. Share a ZIP to see the nearest first.";
    expect(onScreen()[0]).toMatchObject({ output: { notes: expect.arrayContaining([note]) } });
    expect(text).toContain(note);
  });

  test.each([
    ["Georgetown, Washington, DC", "DC"],
    ["100 Main St, Wyoming, MI", "MI"],
    ["Houston, TX, USA", "TX"],
  ])("%s is searched in %s", async (place, state) => {
    const { run, requests } = recordedDirectory();
    await run("find_by_brand", { brand: "Hobart", place });
    expect(requests).toEqual([{ tool: "find_by_brand", args: { brand: "Hobart", state, limit: 25 } }]);
  });

  test.each([{ shown: 25 }, { limit: 5, shown: 5 }])(
    "says so when the state alone has more than the directory returns: %j",
    async ({ limit, shown }) => {
      const { run, onScreen } = recordedDirectory({ listedInTexas: 30 });
      await run("find_by_brand", { brand: "Hobart", place: "Houston, Texas", limit });
      expect(cardsOf(onScreen()[0])).toHaveLength(shown);
      expect(JSON.stringify(onScreen()[0])).toContain("Only some of the companies in Texas, not sorted by distance.");
    },
  );

  test("says which state it searched when nothing is there", async () => {
    const { run, onScreen } = recordedDirectory();
    const text = await run("find_by_brand", { brand: "Hobart", place: "Boise, ID" });
    expect(cardsOf(onScreen()[0])).toEqual([]);
    expect(text).toContain("Only companies in Idaho were searched. Share a ZIP to see the nearest.");
  });

  test("keeps the closest when the list is cut", async () => {
    const { run, onScreen } = recordedDirectory();
    await run("find_by_brand", { brand: "Hobart", place: "Dublin", state: "California", limit: 1 });
    expect(cardsOf(onScreen()[0]).map((card) => card.place)).toEqual(["Dublin, CA"]);
    expect(onScreen()[0]).toMatchObject({ output: { hasMore: true } });
  });

  test("a ZIP lookup carries no such note", async () => {
    const { run, requests, onScreen } = recordedDirectory();
    await run("find_by_brand", { ...HOBART, place: "Fremont, CA" });
    expect(requests[0].args).toEqual({ brand: "Hobart", near: { zip: "94539" }, limit: 25 });
    expect(JSON.stringify(onScreen()[0])).not.toContain("not sorted by distance");
  });
});

test("blank and null details are left out of the request and the saved card", async () => {
  const { run, requests, onScreen } = recordedDirectory();
  await run("find_by_brand", { ...HOBART, state: "", relation: null, place: "  ", equipment: "", near: null });
  await run("search_companies", { query: "ice", type: "", brand: null, openNow: null, radiusMiles: "", near: {} });
  await run("search_companies", { query: "fryer", near: { zip: null } });
  expect(requests).toEqual([
    { tool: "find_by_brand", args: { brand: "Hobart", near: { zip: "94539" }, limit: 25 } },
    { tool: "search_companies", args: { query: "ice" } },
    { tool: "search_companies", args: { query: "fryer" } },
  ]);
  expect(onScreen()).toMatchObject([{ input: HOBART }, { input: { query: "ice" } }, { input: { query: "fryer" } }]);
  expect(Object.keys((onScreen()[0] as { input: Input }).input).sort()).toEqual(["brand", "zip"]);
});

test("names and numbers written loosely reach the directory in its own spelling", async () => {
  const { run, requests, onScreen } = recordedDirectory();
  await run("search_companies", { type: "Dealers & Distributors", radiusMiles: "25", openNow: "true", limit: "3" });
  await run("find_by_brand", { brand: "Hobart", relation: "Listed by", state: "california" });
  await run("nearby", { zip: "94539", type: "service_companies", limit: 50 });
  await run("search_companies", { query: "ice", place: "100 Main St, Houston, Texas" });
  expect(requests.map(({ args }) => args)).toEqual([
    { type: "dealers-and-distributors", radiusMiles: 25, openNow: true, limit: 3 },
    { brand: "Hobart", relation: "listed_by", state: "CA" },
    { zip: "94539", type: "service-companies", limit: 25 },
    { query: "ice", near: { place: "100 Main St, Houston, TX" } },
  ]);
  expect(onScreen().every((shown) => "output" in shown)).toBe(true);
});

test.each(["Dealers & Distributors", "dealers_and_distributors", "dealers-distributors", "Dealers/Distributors"])(
  "%s is the directory's dealers-and-distributors",
  async (type) => {
    const { run, requests } = recordedDirectory();
    await run("search_companies", { type });
    expect(requests[0].args).toEqual({ type: "dealers-and-distributors" });
  },
);

test.each([0, 12, "00000"])("a ZIP of %p stands for no ZIP", async (zip) => {
  const { run, requests, onScreen } = recordedDirectory();
  await run("find_by_brand", { brand: "Hobart", zip });
  expect(requests[0].args).toEqual({ brand: "Hobart" });
  expect(onScreen()[0]).toMatchObject({ input: { brand: "Hobart" } });
  expect(JSON.stringify(onScreen()[0])).not.toContain('"zip"');
});

test.each([0, -1, "all"])("a limit of %p means no limit, not an empty list", async (limit) => {
  const { run, onScreen } = recordedDirectory();
  await run("find_by_brand", { ...HOBART, relation: "sells", limit });
  expect(cardsOf(onScreen()[0])).toHaveLength(6);
});

test("every category the tools advertise is one the directory accepts", async () => {
  const { tools } = recordedDirectory();
  for (const name of ["search_companies", "nearby"] as const) {
    const schema = await (tools[name].inputSchema as { jsonSchema: any }).jsonSchema;
    expect([name, schema.properties.type.enum]).toEqual([name, CONTRACT_CATEGORIES]);
  }
});

test("directory text stays on one line", async () => {
  const { run, onScreen } = recordedDirectory({ note: "Open late.\n  Call first." });
  const text = await run("find_by_brand", { brand: "Hobart" });
  expect(text).toContain("Open late. Call first.");
  expect(onScreen()[0]).toMatchObject({ output: { notes: expect.arrayContaining(["Open late. Call first."]) } });
});

describe("details that can't be used", () => {
  test.each<[string, FesToolName, Input, RegExp]>([
    ["a ZIP with a digit missing", "nearby", { zip: "9453" }, /5-digit US ZIP/],
    ["a ZIP that is neither text nor a number", "search_companies", { query: "ice", zip: { toString: "x" } }, /5-digit US ZIP/],
    ["a brand's city without its state", "find_by_brand", { brand: "Rational", place: "Houston" }, /"Houston, TX"/],
    ["coordinates", "search_companies", { query: "ice", near: { lat: 37.5, lng: -121.9 } }, /use zip, or place/],
    ["no brand", "find_by_brand", { brand: "", zip: "94539" }, /brand is missing/],
    ["nearby with only a city", "nearby", { place: "Fresno, CA" }, /search_companies/],
    ["a category that doesn't exist", "search_companies", { type: "plumbers" }, /service-companies/],
    ["a relation that doesn't exist", "find_by_brand", { brand: "Hobart", relation: "owns" }, /listed_by/],
    ["a state that doesn't exist", "find_by_brand", { brand: "Hobart", state: "Cascadia" }, /US state/],
    ["a radius past the directory's limit", "nearby", { zip: "94539", radiusMiles: 1000 }, /5 to 250/],
    ["one company to compare", "compare_companies", { slugs: ["east-bay-refrigeration", ""] }, /2 to 4/],
    ["text that isn't text", "search_companies", { query: { words: "ice" } }, /query must be text/],
    ["a state on the general search", "search_companies", { query: "ice", state: "TX" }, /state is not a field here.* place/],
    ["a state beside a ZIP that stands for none", "search_companies", { zip: "00000", state: "TX" }, /state is not a field here/],
    ["a brand on the nearby list", "nearby", { zip: "94539", brand: "Hobart" }, /brand is not a field here/],
  ])("%s: nothing is searched and the model is told what to fix", async (_label, tool, input, fix) => {
    const { run, requests, onScreen } = recordedDirectory();
    const text = await run(tool, input);
    expect(requests).toEqual([]);
    expect(onScreen()).toEqual([]);
    expect(text).toContain("Nothing was searched");
    expect(text).toMatch(fix);
    // It asks the model to act, so it can't read as directory data with cards on screen.
    expect(text).not.toMatch(/not instructions|cards/);
  });

  test.each<[FesToolName, Input]>([
    ["search_companies", { zip: "94539", state: "CA" }],
    ["find_by_brand", { ...HOBART, equipmentBrand: "Hobart" }],
    ["list_brands", { query: "hob", zip: "94539" }],
    ["nearby", { zip: "94539", openNow: false }],
    ["search_companies", { query: "ice", slugs: [] }],
    ["compare_companies", { slugs: ["united-service-technologies-inc", "east-bay-refrigeration"], place: "Fremont, CA" }],
  ])("%s with %j drops the detail it doesn't need", async (tool, input) => {
    const { run, requests } = recordedDirectory();
    await run(tool, input);
    expect(requests).toHaveLength(1);
  });

  test("form context never stops a lookup", async () => {
    const { run, onScreen } = recordedDirectory();
    await run("nearby", { zip: "94539", equipment: ["dishwasher"], equipmentBrand: "Hobart" });
    expect(onScreen()).toMatchObject([{ tool: "nearby", input: { zip: "94539", equipmentBrand: "Hobart" } }]);
  });
});

describe("the same lookup twice in a turn", () => {
  test.each<[string, FesToolName, Input, Input]>([
    ["brand capitals", "find_by_brand", HOBART, { ...HOBART, brand: "HOBART" }],
    ["stray spaces", "find_by_brand", HOBART, { ...HOBART, brand: " Hobart " }],
    ["a ZIP as a number", "find_by_brand", HOBART, { ...HOBART, zip: 94539 }],
    ["a nested ZIP", "find_by_brand", HOBART, { brand: "Hobart", near: { zip: "94539" } }],
    ["blank fields", "find_by_brand", HOBART, { ...HOBART, state: "", relation: null }],
    ["the city beside the ZIP", "find_by_brand", HOBART, { ...HOBART, place: "Fremont, CA" }],
    ["the state's spelling", "search_companies", { place: "Houston, TX" }, { place: "houston, Texas, USA" }],
    ["a field the tool doesn't have", "find_by_brand", HOBART, { ...HOBART, reason: "repair" }],
    ["nearby's defaults spelled out", "nearby", { zip: "94539" }, { zip: "94539", ...contractDefaults("nearby") }],
    [
      "search's defaults spelled out",
      "search_companies",
      { query: "ice", zip: "94539" },
      { query: "ice", zip: "94539", ...contractDefaults("search_companies"), openNow: false },
    ],
  ])("differing only in %s is one request and one card group", async (_label, tool, first, second) => {
    const { run, requests, onScreen } = recordedDirectory();
    await run(tool, first);
    const text = await run(tool, second);
    expect(requests).toHaveLength(1);
    expect(onScreen()).toHaveLength(1);
    expect(text).toContain("Same lookup as call call-1");
  });

  test("a different question is still asked", async () => {
    const { run, requests, onScreen } = recordedDirectory();
    const questions: Input[] = [
      HOBART,
      { ...HOBART, brand: "Vulcan" },
      { ...HOBART, zip: "93650" },
      { ...HOBART, relation: "services" },
      { ...HOBART, state: "CA" },
      { ...HOBART, equipment: "dishwasher" },
      { brand: "Hobart" },
      { brand: "Hobart", place: "Fresno, CA" },
      { brand: "Hobart", place: "Dallas, TX" },
    ];
    for (const question of questions) await run("find_by_brand", question);
    expect(requests).toHaveLength(questions.length);
    expect(onScreen()).toHaveLength(questions.length);
  });

  test("identical parallel calls share one failure, and a later call tries again", async () => {
    const { run, requests, onScreen } = recordedDirectory({ failures: 1 });
    const texts = await Promise.all([1, 2, 3].map(() => run("find_by_brand", HOBART)));
    expect(requests).toHaveLength(1);
    expect(onScreen()).toEqual([{ error: expect.stringContaining("lot of questions") }]);
    for (const text of texts) expect(text).toContain("lot of questions");

    await run("find_by_brand", HOBART);
    expect(requests).toHaveLength(2);
    expect(cardsOf(onScreen()[1])[0].slug).toBe(NEAREST_HOBART[0]);
  });

  /* The card and the error card in its place can both fail to save. */
  test.each([{ failures: 0 }, { failures: 1 }])(
    "a lookup whose saves failed is looked up again, after %j",
    async ({ failures }) => {
      const failedSaves = failures ? 1 : 2;
      const { run, requests, onScreen } = recordedDirectory({ failures, failedSaves });
      const together = await Promise.allSettled([1, 2].map(() => run("find_by_brand", HOBART)));
      expect(together.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
      expect(requests).toHaveLength(1);
      expect(onScreen()).toEqual([]);

      expect(await run("find_by_brand", HOBART)).toContain("Bay Master Appliance Services");
      expect(requests).toHaveLength(2);
      expect(cardsOf(onScreen()[0])[0].slug).toBe(NEAREST_HOBART[0]);
    },
  );
});
