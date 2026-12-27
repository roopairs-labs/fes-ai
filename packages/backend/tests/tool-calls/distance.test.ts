import { describe, expect, test } from "bun:test";

import { cardsOf, recordedDirectory } from "./replay";

/* "hobart repair 94539" listed ten companies: two close by, four 216 to 427
   miles away and four with no distance on file. The expected lists are read by
   hand off docs/fes/mcp-transcripts/06-find_by_brand.md. */

type Input = Record<string, unknown>;
type Changes = Parameters<typeof recordedDirectory>[0];

const REPAIR = { brand: "Hobart", relation: "services", zip: "94539" };
/** 10.7 and 84.1 miles. */
const WITHIN_100 = ["bay-master-appliance-services", "golden-state-equipment-repair"];
/** 216, 322.4, 406.7 and 426.6 miles. */
const FARTHER = [
  "commercial-appliance-repairs",
  "premium-appliance-services-llc",
  "synergy-service",
  "ech-commercial-appliance-repair",
];
const NO_DISTANCE = ["cheftech-solutions", "fix-time", "mg-service", "supreme-q-service"];

const NOTHING_CLOSE = "None of these companies is known to be within 100 miles.";
const notShown = (count: number) => `Not shown: ${count} more over 100 miles away.`;
const noDistance = (...companies: string[]) => `Not shown, no distance on file: ${companies.join(", ")}.`;
const CHEFTECH = "ChefTech Solutions (San Diego, CA)";
const FIX_TIME = "Fix Time (Santa Clarita, CA)";
const LYTLE = "Lytle Food Equipment Group (Santa Rosa, CA)";
const MG = "MG Service (Anaheim Hills, CA)";
const SUPREME = "Supreme Q Service (Glendale, CA)";
const FOUR_UNKNOWN = noDistance(CHEFTECH, FIX_TIME, MG, SUPREME);

async function search(input: Input, changes?: Changes) {
  const { run, requests, onScreen } = recordedDirectory(changes);
  const text = await run("find_by_brand", input);
  const [shown] = onScreen();
  const { notes, hasMore } = (shown as { output: { notes: string[]; hasMore: boolean } }).output;
  return { text, requests, notes, hasMore, slugs: cardsOf(shown).map(({ slug }) => slug) };
}

describe("a brand search near a ZIP", () => {
  test("shows the companies within 100 miles and says how many it left out", async () => {
    const { slugs, notes, hasMore, text } = await search(REPAIR);
    expect(slugs).toEqual(WITHIN_100);
    // The directory's own notes count all ten, which a list of two can't show.
    expect(notes).toEqual([notShown(4), FOUR_UNKNOWN]);
    // "More companies match. Ask to narrow it down." would send people the wrong way.
    expect(hasMore).toBe(false);
    expect(text).toContain(notShown(4));
    // One of these can be in the ZIP's own city, so the model hears their names.
    expect(text).toContain(FOUR_UNKNOWN);
    expect(text).not.toContain(FARTHER[0]);
  });

  test("counts 100 miles as within 100 miles", async () => {
    // Golden State Equipment Repair, 84.1 miles away in the recording.
    expect((await search(REPAIR, { milesFarther: 15.9 })).slugs).toEqual(WITHIN_100);
  });

  test("keeps a directory note that doesn't count the list", async () => {
    const note = 'No Hobart service list is on file, so no company reads "Listed by Hobart".';
    expect((await search(REPAIR, { note })).notes).toEqual([notShown(4), FOUR_UNKNOWN, note]);
  });

  test("with nothing that close, shows the farther ones nearest first and says so", async () => {
    const { slugs, notes, text } = await search(REPAIR, { milesFarther: 100 });
    expect(slugs).toEqual([...WITHIN_100, ...FARTHER, ...NO_DISTANCE]);
    expect(notes[0]).toBe(NOTHING_CLOSE);
    expect(notes.join(" ")).toContain("Coverage not confirmed");
    expect(text).toContain(NOTHING_CLOSE);
  });

  /* The directory sends 25 at most, the brand's own listings first, so someone
     closer can be missing from the list it sent. */
  test("only speaks for the companies listed when the directory had more", async () => {
    const { slugs, notes, hasMore } = await search({ brand: "Hobart", zip: "94539" }, { listedInTexas: 30 });
    expect(slugs).toHaveLength(25);
    expect(slugs).not.toContain(WITHIN_100[0]);
    expect(notes[0]).toBe(NOTHING_CLOSE);
    expect(hasMore).toBe(true);
  });

  test.each(["covered", "edge"] as const)(
    "keeps a company whose confirmed service area reaches the ZIP (%s), however far away",
    async (state) => {
      const confirmedArea = { "synergy-service": state, "fix-time": state };
      const near = await search(REPAIR, { confirmedArea });
      expect(near.slugs).toEqual([...WITHIN_100, "synergy-service", "fix-time"]);
      expect(near.notes).toEqual([notShown(3), noDistance(CHEFTECH, MG, SUPREME)]);

      const far = await search(REPAIR, { confirmedArea, milesFarther: 100 });
      expect(far.slugs).toEqual(["synergy-service", "fix-time"]);
    },
  );

  test("says nothing about far companies when only the ones with no distance are left out", async () => {
    const confirmedArea = Object.fromEntries(FARTHER.map((slug) => [slug, "covered" as const]));
    const { slugs, notes } = await search(REPAIR, { confirmedArea });
    expect(slugs).toEqual([...WITHIN_100, ...FARTHER]);
    expect(notes).toEqual([FOUR_UNKNOWN]);
  });

  test("a service area that leaves the ZIP out is no reason to keep a far company", async () => {
    const { slugs } = await search(REPAIR, { confirmedArea: { "synergy-service": "not_listed" } });
    expect(slugs).toEqual(WITHIN_100);
  });

  test("keeps a company with no distance on file when it is in the city asked about", async () => {
    // Fix Time is in Santa Clarita. The other three with no distance are elsewhere.
    const { slugs, notes } = await search({ ...REPAIR, place: "Santa Clarita, CA" });
    expect(slugs).toEqual([...WITHIN_100, "fix-time"]);
    expect(notes).toEqual([notShown(4), noDistance(CHEFTECH, MG, SUPREME)]);
  });

  test("a known distance decides, even for a company in the city asked about", async () => {
    // ChefTech has no distance. ECH is in San Diego too, 426.6 miles from the ZIP.
    const { slugs, notes } = await search({ ...REPAIR, place: "San Diego, CA" });
    expect(slugs).toEqual([...WITHIN_100, "cheftech-solutions"]);
    expect(notes).toEqual([notShown(4), noDistance(FIX_TIME, MG, SUPREME)]);
  });

  test("a city without its state is no reason to keep a company with no distance", async () => {
    // There is a Glendale in Arizona too, and the ZIP could be there.
    const { slugs, notes } = await search({ ...REPAIR, place: "Glendale" });
    expect(slugs).toEqual(WITHIN_100);
    expect(notes).toEqual([notShown(4), FOUR_UNKNOWN]);
  });

  test("holds for the brand's own listings", async () => {
    const { slugs, notes } = await search(
      { ...REPAIR, relation: "listed_by" },
      { listedInTexas: 3, confirmedArea: { "listed-in-texas-2": "covered" } },
    );
    expect(slugs).toEqual(["listed-in-texas-2"]);
    expect(notes).toEqual([notShown(2)]);
  });

  test("a company only another brand lists comes after the rest, however close", async () => {
    const [nearest, next] = WITHIN_100;
    expect((await search(REPAIR, { listedBy: { [nearest]: ["Vulcan"] } })).slugs).toEqual([next, nearest]);
  });

  test("holds when the search doesn't say what kind of company it wants", async () => {
    const { slugs, notes } = await search({ brand: "Hobart", zip: "94539" });
    expect(slugs).toEqual([
      "bay-master-appliance-services",
      "cal-west-service-inc",
      "hobart-sales-and-service-traboh-inc",
      "premier-marketing-group",
      "golden-state-equipment-repair",
    ]);
    expect(notes).toEqual([notShown(9), noDistance(CHEFTECH, FIX_TIME, LYTLE, MG, SUPREME)]);
  });

  test("a limit cuts what is close, and there is more to ask for", async () => {
    const { slugs, notes, hasMore } = await search({ ...REPAIR, limit: 1 });
    expect(slugs).toEqual(WITHIN_100.slice(0, 1));
    expect(notes).toEqual([notShown(4), FOUR_UNKNOWN]);
    expect(hasMore).toBe(true);
  });
});

describe("a brand search where distance doesn't settle it", () => {
  /* Reps cover whole regions, and dealers and parts suppliers ship. */
  test.each([
    ["reps", 3],
    ["sells", 6],
  ])("%s are listed at any distance, nearest first", async (relation, count) => {
    const { slugs, notes } = await search({ ...REPAIR, relation });
    expect(slugs).toHaveLength(count);
    expect(notes.join(" ")).not.toContain("100 miles");
  });

  test("a brand with no companies says nothing about distance", async () => {
    const { slugs, notes } = await search({ ...REPAIR, relation: "listed_by" });
    expect(slugs).toEqual([]);
    expect(notes.join(" ")).not.toContain("100 miles");
  });

  test.each<Input>([{ zip: undefined }, { zip: undefined, state: "CA" }, { zip: undefined, place: "Fremont, CA" }])(
    "with no ZIP (%j) every company shows",
    async (where) => {
      const { slugs, notes } = await search({ ...REPAIR, ...where });
      expect(slugs).toHaveLength(10);
      expect(notes.join(" ")).not.toContain("100 miles");
    },
  );
});
