import { expect, test } from "bun:test";

import { checkPlaceConflict, placeGap } from "../../convex/fes/placeCheck";
import { cardsOf, recordedDirectory } from "./replay";

/* A city and a ZIP are looked up together: the wrong answer is either a pointless
   question for the user, or results for the wrong city. */

type Row = { name: string; admin1: string; latitude: number; longitude: number; postcodes: string[] };
const at = (name: string, admin1: string, latitude: number, longitude: number, postcodes: string[] = []): Row => ({
  name,
  admin1,
  latitude,
  longitude,
  postcodes,
});

/** The geocoder's rows, biggest city first. It returns ten at most, so a small
 *  town that shares its name with many others is missing. */
const ROWS: Record<string, Row[]> = {
  Portland: [at("Portland", "Oregon", 45.523, -122.676), at("Portland", "Maine", 43.661, -70.255)],
  Springfield: [at("Springfield", "Missouri", 37.215, -93.298), at("Springfield", "Massachusetts", 42.101, -72.59)],
  "Kansas City": [at("Kansas City", "Missouri", 39.1, -94.578), at("Kansas City", "Kansas", 39.114, -94.627)],
  Fremont: [at("Fremont", "California", 37.548, -121.989)],
  Ketchikan: [at("Ketchikan", "Alaska", 55.342, -131.646, ["99901", "99950"])],
  Washington: [at("Washington", "District of Columbia", 38.895, -77.036)],
  "04101": [at("Portland", "Maine", 43.661, -70.255)],
  "04106": [at("South Portland", "Maine", 43.641, -70.241)],
  "05156": [at("Springfield", "Vermont", 43.298, -72.482)],
  "11211": [at("Brooklyn", "New York", 40.65, -73.95)],
  "64106": [at("Kansas City", "Missouri", 39.105, -94.569)],
  "94539": [at("Fremont", "California", 37.516, -121.912)],
  "96898": [at("Wake Island", "", 19.28, 166.65)],
  "98101": [at("Seattle", "Washington", 47.61, -122.334)],
  "99950": [at("Edna Bay", "Alaska", 55.95, -133.66)],
};

function geocoder() {
  const asked: string[] = [];
  const fetchDouble = (async (url: string) => {
    const name = new URL(url).searchParams.get("name") ?? "";
    asked.push(name);
    return Response.json({ results: ROWS[name] ?? [] });
  }) as unknown as typeof fetch;
  return { asked, fetch: fetchDouble };
}

test.each([
  ["04101", "Portland", "the ZIP is in the smaller Portland"],
  ["04106", "Portland", "the ZIP is next to the smaller Portland"],
  ["05156", "Springfield", "the geocoder never lists that Springfield"],
  ["64106", "Kansas City, KS", "the ZIP is across the state line"],
  ["99950", "Ketchikan", "the ZIP is that city's, 89 miles out"],
  ["98101", "Washington", "the ZIP is in the state of that name"],
  ["98101", "WA", "the ZIP is in that state"],
])("%s with %s is no conflict: %s", async (zip, place) => {
  expect(await checkPlaceConflict({ zip, place }, geocoder())).toEqual({ conflict: false });
});

test.each([
  ["11211", "Portland", "Brooklyn, NY", "Portland, OR"],
  ["04101", "Portland, OR", "Portland, ME", "Portland, OR"],
  ["05156", "Springfield, MO", "Springfield, VT", "Springfield, MO"],
  ["96898", "Portland", "Wake Island", "Portland, OR"],
])("%s with %s is still a question, naming %s and %s", async (zip, place, zipLabel, placeLabel) => {
  expect(await checkPlaceConflict({ zip, place }, geocoder())).toMatchObject({ conflict: true, zipLabel, placeLabel });
});

test.each([
  ["Saint Louis, MO", "St. Louis, MO"],
  ["Ft Worth, Texas", "Fort Worth, TX"],
  ["Mount Vernon, NY", "Mt. Vernon, NY"],
])("%s is %s", (asked, onFile) => {
  expect(placeGap(asked, onFile)).toBe(0);
});

test("a turn checks one city and ZIP once, however many lookups use them", async () => {
  const geo = geocoder();
  const { run, onScreen } = recordedDirectory({ geo: geo.fetch });
  const where = { zip: "94539", place: "Fremont, CA" };
  await Promise.all([run("find_by_brand", { brand: "Hobart", ...where }), run("nearby", where)]);
  await run("find_by_brand", { brand: "Hobart", ...where, place: "fremont, ca" });
  expect(onScreen().map((shown) => cardsOf(shown).length > 0)).toEqual([true, true]);
  expect(geo.asked.sort()).toEqual(["94539", "Fremont"]);

  expect(await run("nearby", { zip: "94539", place: "Portland" })).toContain("Location conflict: ZIP 94539");
  expect(geo.asked).toHaveLength(4);
});
