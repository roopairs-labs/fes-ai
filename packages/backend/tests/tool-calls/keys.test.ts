import { expect, test } from "bun:test";

import type { FesToolName } from "../../convex/fes/schemas";
import { recordedDirectory } from "./replay";

/* The duplicate check drops a repeat's card, so merging two different questions
   would hide an answer. Every field a tool searches by asks a new question. */

type Input = Record<string, unknown>;

test.each<[FesToolName, Input, Input]>([
  ["search_companies", { zip: "94539" }, { query: "ice" }],
  ["search_companies", { zip: "94539" }, { type: "manufacturers" }],
  ["search_companies", { zip: "94539" }, { brand: "Hobart" }],
  ["search_companies", { zip: "94539" }, { radiusMiles: 100 }],
  ["search_companies", { zip: "94539" }, { openNow: true }],
  ["search_companies", { place: "Fremont, CA" }, { place: "Fresno, CA" }],
  ["nearby", { zip: "94539" }, { zip: "93650" }],
  ["nearby", { zip: "94539" }, { type: "manufacturers" }],
  ["nearby", { zip: "94539" }, { radiusMiles: 100 }],
  ["nearby", { zip: "94539" }, { equipmentBrand: "Hobart" }],
  ["find_by_brand", { brand: "Hobart" }, { state: "CA" }],
  ["find_by_brand", { brand: "Hobart", place: "Fresno, CA" }, { place: "San Diego, CA" }],
  ["get_company", { slug: "a" }, { slug: "b" }],
  ["check_coverage", { slug: "a", zip: "94539" }, { slug: "b" }],
  ["check_coverage", { slug: "a", zip: "94539" }, { zip: "93650" }],
  ["check_coverage", { slug: "a", zip: "94539" }, { place: "Fremont, CA" }],
  ["list_brands", {}, { query: "hob" }],
  ["get_brand", { slug: "a" }, { slug: "b" }],
  ["get_brand", { slug: "a" }, { state: "CA" }],
  ["compare_companies", { slugs: ["a", "b"] }, { slugs: ["a", "c"] }],
  ["compare_companies", { slugs: ["a", "b"] }, { zip: "94539" }],
])("%s %j, then with %j, is two questions", async (tool, first, change) => {
  const { run, requests } = recordedDirectory();
  await run(tool, first);
  await run(tool, { ...first, ...change });
  expect(requests).toHaveLength(2);
});

test("the same slug sent to two tools is two questions", async () => {
  const { run, requests } = recordedDirectory();
  await run("get_company", { slug: "hobart" });
  await run("get_brand", { slug: "hobart" });
  expect(requests.map(({ tool }) => tool)).toEqual(["get_company", "get_brand"]);
});
