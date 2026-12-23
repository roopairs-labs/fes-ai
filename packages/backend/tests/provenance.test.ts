import { expect, test } from "bun:test";

import { askedBrand, otherBrandListings, rankForBrand } from "../convex/fes/provenance";
import { summarizeForModel } from "../convex/fes/summary";
import { createFesTools } from "../convex/fes/tools";

const card = (slug: string, listedBy: string[], phone: string | null = "555-0100") => ({
  slug,
  name: slug,
  types: ["service-companies"],
  url: null,
  place: "Seattle, WA",
  miles: 3,
  phone,
  listedBy,
  cfesa: false,
  brands: [],
  evidence: [],
});

test("a Jackson listing on a Hoshizaki search is flagged as another brand's", () => {
  expect(otherBrandListings(card("a", ["Jackson"]), "Hoshizaki")).toEqual(["Jackson"]);
  expect(otherBrandListings(card("b", ["Hoshizaki America"]), "hoshizaki")).toEqual([]);
  expect(otherBrandListings(card("c", []), "Hoshizaki")).toEqual([]);
  expect(otherBrandListings(card("d", ["Jackson"]), null)).toEqual([]);
});

test("cards listed only for another brand sort after the rest, order otherwise kept", () => {
  const ranked = rankForBrand([card("jackson", ["Jackson"]), card("plain", []), card("hoshi", ["Hoshizaki"])], "Hoshizaki");
  expect(ranked.map((c) => c.slug)).toEqual(["plain", "hoshi", "jackson"]);
});

test("the model digest says the listing is for a different brand and flags rows with no phone", () => {
  const result = {
    tool: "find_by_brand",
    input: { brand: "Hoshizaki" },
    output: {
      brand: { slug: "hoshizaki", name: "Hoshizaki" },
      results: [card("jackson-co", ["Jackson"]), card("no-phone", [], null)],
      notes: [],
      hasMore: false,
    },
  } as never;
  expect(askedBrand(result)).toBe("Hoshizaki");
  const text = summarizeForModel(result);
  expect(text).toMatch(/Listed by Jackson \(a different brand, not a Hoshizaki listing\)/);
  expect(text).toMatch(/no-phone[^\n]*no phone on file/);
});

test("brand results reach the cards with other-brand listings ranked last", async () => {
  let saved: unknown;
  const tools = createFesTools({
    client: {
      call: async () => ({
        brand: { slug: "hoshizaki", name: "Hoshizaki" },
        results: [card("jackson-co", ["Jackson"]), card("hoshi-co", ["Hoshizaki"])],
        notes: [],
        hasMore: false,
      }),
    } as never,
    onPhase: async (write) => {
      if ("result" in write) saved = write.result;
    },
  });
  await tools.find_by_brand.execute!({ brand: "Hoshizaki" }, { toolCallId: "t", messages: [] } as never);
  const output = (saved as { output: { results: { slug: string }[] } }).output;
  expect(output.results.map((r) => r.slug)).toEqual(["hoshi-co", "jackson-co"]);
});

test("an empty or one-row result tells the model to give the official contact path, not a dispatch", () => {
  const empty = summarizeForModel({
    tool: "search_companies",
    input: { query: "Southbend", zip: "92101" },
    output: { results: [], notes: [], hasMore: false },
  } as never);
  expect(empty).toMatch(/official service contact path/);
  expect(empty).toMatch(/Never say anyone will dispatch, book or charge a fee/);
  const full = summarizeForModel({
    tool: "search_companies",
    input: { query: "Hobart" },
    output: { results: [card("a", []), card("b", [])], notes: [], hasMore: false },
  } as never);
  expect(full).not.toMatch(/sparse/);
});
