/* FES Directory writes some notes for whoever called it: "raise limit to see
   them", "Find brands with list_brands". A person reads them too, under the
   cards and in replies, so here they say what a person can do. Shared by the
   model digest and the cards so the two can't disagree. */

/** The most companies one lookup can list (docs/fes/fes-mcp-contract.json). */
const MOST_LISTED = 25;

const LEFT_OUT = /^(\d+) more within (\d+) mi; raise limit to see them\.$/;
const UNKNOWN_BRAND = /^(No brand matches .+\.) Find brands with list_brands\.$/;
const NOT_LINKED = /^No published company links to (.+?)(?: as (services|listed_by|reps|parts|sells))?( in [A-Z]{2})?\.$/;

/** A brand's link to a company, the way a company's label says it. */
const LINKS: Record<string, (brand: string) => string> = {
  services: (brand) => `says it services ${brand}`,
  listed_by: (brand) => `is listed by ${brand}`,
  reps: (brand) => `represents ${brand}`,
  parts: (brand) => `stocks ${brand} parts`,
  sells: (brand) => `sells ${brand}`,
};

/** `shown` is how many companies are on the list the notes came with. */
export function plainNotes(notes: string[], shown: number): string[] {
  return notes.map((note) => plainNote(note, shown)).filter(Boolean);
}

/** Whether a note says the directory doesn't have the brand searched for. */
export function isUnknownBrand(note: string): boolean {
  return UNKNOWN_BRAND.test(note);
}

function plainNote(note: string, shown: number): string {
  const [, more, miles] = LEFT_OUT.exec(note) ?? [];
  if (more) {
    const they = more === "1" ? "it" : "them";
    const next = shown + Number(more) <= MOST_LISTED ? `see ${they}` : "narrow it down";
    return `${more} more within ${miles} miles. Ask to ${next}.`;
  }
  const [, unknownBrand] = UNKNOWN_BRAND.exec(note) ?? [];
  if (unknownBrand) return `${unknownBrand} Try another spelling or the parent company.`;
  const [, brand, relation, where = ""] = NOT_LINKED.exec(note) ?? [];
  if (brand) {
    const link = relation ? LINKS[relation](brand) : `is linked to ${brand}`;
    return `No company on file ${link}${where}.`;
  }
  return withoutCallerParts(note);
}

/** A tool's name, a value in its own spelling, or one of its settings. */
const FOR_THE_CALLER = /[a-z]_[a-z]|\blimit\b|\bslugs?\b/;

/** The directory can add a note at any time. One we don't know keeps what it
 *  says and loses the part only its caller can act on. */
function withoutCallerParts(note: string): string {
  const parts = note.split(/(?<=[.;])\s+/);
  const kept = parts.filter((part) => !FOR_THE_CALLER.test(part));
  return kept.length === parts.length ? note : kept.join(" ").replace(/;$/, ".");
}
