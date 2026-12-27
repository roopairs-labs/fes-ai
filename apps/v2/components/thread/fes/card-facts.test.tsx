// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FES_TOOLS, type Evidence, type FesResult } from "@whirl/backend/convex/fes/schemas";
import { cfesa } from "../../../../../packages/connectors/src/connectors/cfesa";
import { jackson } from "../../../../../packages/connectors/src/connectors/jackson";

import { FES_EMPTY_PROFILE_FIXTURE, FES_PROFILE_FIXTURE } from "@/test/fixtures/fes";
import { recordedFes } from "@/test/fixtures/fes-recorded";
import { CompanyProfileView } from "./company-panel";
import { LocationRow } from "./company-rows";
import { BrandsTab } from "./company-tab-brands";
import { CompanyTab, CoverageTab, CredentialsTab } from "./company-tab-sections";
import type { CompanyProfile } from "./company-tabs";
import { evidenceText, formatMiles, formatPhone, hoursLine, sourceName, telHref } from "./fes-format";
import { FES_RENDERERS } from "./renderers";

/* One fact, one reading: a phone, a distance, hours, coverage and a source
   say the same thing on every FES card, rendered from what the directory
   really answered. */

const RAW_ID = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/;
const stay = () => {};

function text(node: ReactNode): string {
  return renderToStaticMarkup(<>{node}</>)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function card(result: FesResult): ReactNode {
  const kind = FES_TOOLS[result.tool].phase;
  return FES_RENDERERS[kind]({
    phase: { kind, fes: result } as never,
    key: 0,
    animate: false,
    order: 0,
    messageTerminal: true,
  });
}

const tabs = (profile: CompanyProfile): [string, ReactNode][] => [
  ["overview", <CompanyProfileView key="o" profile={profile} />],
  ["brands", <BrandsTab key="b" profile={profile} onNavigate={stay} />],
  ["coverage", <CoverageTab key="c" profile={profile} onNavigate={stay} />],
  ["credentials", <CredentialsTab key="r" profile={profile} onNavigate={stay} />],
  ["company", <CompanyTab key="y" profile={profile} onNavigate={stay} />],
];

const evidence = (fields: Partial<Evidence>): Evidence => ({
  label: "Company says",
  assertedBy: "company_says",
  source: "company_site",
  sourceUrl: null,
  seenAt: "2026-12-21",
  ...fields,
});

describe("recorded answers never show the directory's internal text", () => {
  for (const tool of Object.keys(FES_TOOLS) as FesResult["tool"][]) {
    test(tool, () => {
      const out = text(card(recordedFes(tool)));
      expect(out).not.toMatch(RAW_ID);
      expect(out).not.toMatch(/\b(?:unknown|covered|edge|not_listed):/);
      expect(out).not.toMatch(/\bnow (?:open|closed)\b/i);
    });
  }

  for (const [name, tab] of tabs(recordedFes("get_company").output)) {
    test(`profile, ${name} tab`, () => expect(text(tab)).not.toMatch(RAW_ID));
  }
});

describe("compare reads like the other cards", () => {
  const compared = recordedFes("compare_companies");

  test("coverage, hours, distance and sources use the shared wording", () => {
    const out = text(card(compared));
    expect(out).toContain("Coverage Coverage not confirmed Coverage not confirmed");
    expect(out).toContain("Hours M - F 7:00a - 4:00p Hours not confirmed");
    expect(out).toContain("Distance 3.4 mi (Fremont, CA) 15 mi (Hayward, CA)");
    expect(out).toContain("Sources U.S. Census geocoder, CFESA member directory, Company website, Jackson Find a Service Agent");
  });

  test("a phone is a call link in the shared format", () => {
    const html = renderToStaticMarkup(<>{card(compared)}</>);
    expect(html).toMatch(/<a href="tel:7146303569"[^>]*>\(714\) 630-3569<\/a>/);
  });

  test("every coverage state reads as its reason, and a blank value as not on file", () => {
    const rows = [
      { field: "coverage", values: ["covered: Serves Alameda County, CA", "not_listed: Area listed doesn't include this ZIP"] },
      { field: "types", values: ["Service Companies", " "] },
    ];
    const out = text(card({ ...compared, output: { ...compared.output, rows } }));
    expect(out).toContain("Coverage Serves Alameda County, CA Area listed doesn't include this ZIP");
    expect(out).toContain("Types Service Companies Not on file");
  });
});

describe("only a manufacturer's own list counts as a manufacturer listing", () => {
  // A rep firm's brands come from the MAFSI rep list: issuer-backed, but no manufacturer's locator.
  const mafsi = recordedFes("find_by_brand").output.results[0].evidence[0];
  const rep: CompanyProfile = {
    ...recordedFes("get_company").output,
    memberships: [],
    brands: ["Hobart", "Baxter"].map((brand) => ({ brand, relation: "reps", evidence: mafsi })),
  };

  test("the recorded evidence is issuer-backed", () => {
    expect(mafsi).toMatchObject({ assertedBy: "issuer", source: "mafsi" });
  });

  test("the brands tab names the rep list and never the manufacturer's locator", () => {
    const out = text(<BrandsTab profile={rep} onNavigate={stay} />);
    expect(out).toContain("Other sources 2");
    expect(out).toContain("MAFSI rep list");
    expect(out).not.toContain("On manufacturer's locator");
  });

  test("credentials claim no manufacturer listing", () => {
    expect(text(<CredentialsTab profile={rep} onNavigate={stay} />)).toContain("Manufacturer listings 0");
    expect(text(<CompanyProfileView profile={rep} />)).toContain("Credentials Not on file");
  });

  test("the Credentials count covers everything the tab lists", () => {
    // One membership and one manufacturer listing; the rep firm has neither.
    expect(text(<CompanyProfileView profile={FES_PROFILE_FIXTURE} />)).toContain("Credentials 2 Company");
    expect(text(<CompanyProfileView profile={rep} />)).toContain("Credentials 0 Company");
  });

  test("a listing only the company claims isn't one", () => {
    const claimed = { ...rep, brands: [{ brand: "Hobart", relation: "listed_by" as const, evidence: evidence({}) }] };
    expect(text(<BrandsTab profile={claimed} onNavigate={stay} />)).not.toContain("On manufacturer's locator");
    expect(text(<CredentialsTab profile={claimed} onNavigate={stay} />)).toContain("Manufacturer listings 0");
  });

  test("a real Listed by link still counts", () => {
    const out = text(<BrandsTab profile={FES_PROFILE_FIXTURE} onNavigate={stay} />);
    expect(out).toContain("On manufacturer's locator 1");
    expect(out).toContain("Company says 2");
    expect(out).not.toContain("Other sources");
  });
});

describe("who said it", () => {
  test("a company's claim keeps what it claims, once per row", () => {
    const sells = evidence({ label: "Company says it sells Hobart" });
    expect(evidenceText(sells)).toBe("Company says it sells Hobart");
    const profile = { ...FES_PROFILE_FIXTURE, brands: [{ brand: "Hobart", relation: "sells" as const, evidence: sells }] };
    const row = text(<BrandsTab profile={profile} onNavigate={stay} />).split("Find a brand").pop()!;
    expect(row.match(/Company says/g)).toHaveLength(2); // the filter chip and the row
    expect(row).toContain("Company website · Dec 21, 2026");
  });

  test("only an issuer can say Listed by", () => {
    for (const assertedBy of ["company_says", "owner_submitted", "admin", "third_party"] as const) {
      expect(evidenceText(evidence({ label: "Listed by Hobart", assertedBy }))).not.toContain("Listed by");
    }
  });

  test("a third party is named, not shown as an id", () => {
    expect(evidenceText(evidence({ assertedBy: "third_party", source: "company_site_service_area" }))).toBe("Per Company website");
  });

  test("a source seen many times is one source", () => {
    const profile = recordedFes("get_company").output;
    expect(profile.sources).toHaveLength(11);
    expect(text(<CompanyProfileView profile={profile} />)).toContain(
      "From U.S. Census geocoder, CFESA member directory, Company website, Jackson Find a Service Agent · Updated Dec 21, 2026",
    );
    expect(text(<CompanyTab profile={profile} onNavigate={stay} />)).toContain("Sources 4 U.S. Census geocoder Dec 21, 2026");
  });

  test("a source seen on several days has its latest date", () => {
    const sources = ["2026-12-19", "2026-12-21", "2026-12-20"].map((seenAt) => evidence({ seenAt }));
    const profile = { ...FES_PROFILE_FIXTURE, sources };
    expect(text(<CompanyTab profile={profile} onNavigate={stay} />)).toContain("Sources 1 Company website Dec 21, 2026");
  });

  test("a source has the name the locator card gives it", () => {
    expect(sourceName("cfesa")).toBe(cfesa.name);
    expect(sourceName("jackson_wws")).toBe(jackson.name);
  });

  test("an id nobody named yet reads as words, and a name stays as written", () => {
    expect(sourceName("henny_penny")).toBe("Henny Penny");
    expect(sourceName("MAFSI rep list")).toBe("MAFSI rep list");
  });
});

describe("phone", () => {
  test.each([
    ["714-630-3569", "(714) 630-3569", "tel:7146303569"],
    ["800.597.8060", "(800) 597-8060", "tel:8005978060"],
    ["+1 510 555 0142", "(510) 555-0142", "tel:+15105550142"],
    ["1 (800) 597-8060", "(800) 597-8060", "tel:18005978060"],
    ["(510) 555-0142 ext. 31", "(510) 555-0142 ext. 31", "tel:5105550142"],
    ["510-555-0142 x31", "(510) 555-0142 ext. 31", "tel:5105550142"],
    ["510-555-0142 or 510-555-0143", "510-555-0142 or 510-555-0143", "tel:5105550142"],
    ["+44 20 7946 0958", "+44 20 7946 0958", "tel:+442079460958"],
    ["+49 221 555 0142", "+49 221 555 0142", "tel:+492215550142"],
    ["888-SERVANT (737-8268)", "888-SERVANT (737-8268)", "tel:8887378268"],
    ["1-800-FLATTOP (352-8867)", "1-800-FLATTOP (352-8867)", "tel:18003528867"],
    ["All enquiries +44 20 7946 0958", "All enquiries +44 20 7946 0958", "tel:+442079460958"],
    ["44 2079460958", "44 2079460958", "tel:442079460958"],
    ["Parts: 510-555-0142 Ext. 31", "Parts: 510-555-0142 Ext. 31", "tel:5105550142"],
  ])("%s", (raw: string, shown: string, href: string) => {
    expect(formatPhone(raw)).toBe(shown);
    expect(telHref(raw)).toBe(href);
  });

  test("something that can't be dialled is shown, never linked", () => {
    for (const phone of ["Call dispatch", "1-800-FLATTOP", "800-MY-ALTO", "1-888-247-WARE", ""]) {
      expect(telHref(phone)).toBeNull();
      expect(formatPhone(phone)).toBe(phone);
    }
    const location = { ...FES_PROFILE_FIXTURE.locations[0], phone: "Call dispatch" };
    const html = renderToStaticMarkup(<LocationRow location={location} />);
    expect(html).toContain("Call dispatch");
    expect(html).not.toContain("tel:");
  });

  test("a contact with a phone and an email offers both", () => {
    const contacts = [{ phone: "714.630.3569", email: "service@ust-service.com", purpose: "main" }];
    const html = renderToStaticMarkup(<CompanyTab profile={{ ...FES_PROFILE_FIXTURE, contacts }} onNavigate={stay} />);
    expect(html).toContain('href="tel:7146303569"');
    expect(html).toContain('href="mailto:service@ust-service.com"');
  });
});

describe("distance and coverage", () => {
  test("a distance that rounds to ten reads like every other two-digit one", () => {
    expect(formatMiles(9.94)).toBe("9.9 mi");
    expect(formatMiles(9.96)).toBe("10 mi");
    expect(formatMiles(14.5)).toBe("15 mi");
    expect(formatMiles(0)).toBe("0 mi");
  });

  test("unknown coverage never claims the company published nothing", () => {
    const out = text(card(recordedFes("check_coverage")));
    expect(out).toContain("No confirmed service area on file");
    expect(out).not.toMatch(/haven.t published/);
    expect(text(<CoverageTab profile={recordedFes("get_company").output} onNavigate={stay} />)).not.toMatch(/haven.t published/);
  });
});

describe("nothing on file says so", () => {
  test("a company with no locations or brands", () => {
    const out = text(card({ tool: "get_company", input: {}, output: FES_EMPTY_PROFILE_FIXTURE }));
    expect(out).toBe("Sierra Hood Cleaning No locations on file · No brands on file");
  });

  test("a comparison with no facts", () => {
    const compared = recordedFes("compare_companies");
    const html = renderToStaticMarkup(<>{card({ ...compared, output: { ...compared.output, rows: [] } })}</>);
    expect(html).toContain("Nothing on file to compare.");
    expect(html).not.toContain("<table");
  });

  test("a location's kind reads as words", () => {
    const location = { ...FES_PROFILE_FIXTURE.locations[0], kind: "service_center" };
    expect(text(<LocationRow location={location} />)).toContain("Service Center");
  });

  test("hours published as a blank", () => {
    const hours = { state: "as_published", text: " ", openNow: "unknown", evidence: evidence({}) } as const;
    expect(hoursLine(hours)).toBe("Hours not confirmed");
  });
});

describe("a brand's owner", () => {
  const tiles = recordedFes("list_brands");
  const page = recordedFes("get_brand");

  test("a brand that is its own company isn't owned by itself", () => {
    expect(text(card(tiles))).toBe("1 brand Hobart 19 linked companies");
    expect(text(card(page))).toMatch(/^Hobart Listed by Hobart 0/);
  });

  test("another owner reads the same on the tile and the page", () => {
    const owner = { slug: "ali-group", name: "Ali Group" };
    const brands = tiles.output.brands.map((brand) => ({ ...brand, owner: owner.name }));
    expect(text(card({ ...tiles, output: { ...tiles.output, brands } }))).toContain("Hobart Owned by Ali Group");
    expect(text(card({ ...page, output: { ...page.output, owner } }))).toContain("Hobart Owned by Ali Group");
  });

  test("an owner we don't have is said, not skipped", () => {
    const brands = tiles.output.brands.map((brand) => ({ ...brand, owner: null }));
    expect(text(card({ ...tiles, output: { ...tiles.output, brands } }))).toContain("Hobart Owner not on file");
    const unowned = { ...page.output, owner: null, aliases: ["Hobart Corp"] };
    expect(text(card({ ...page, output: unowned }))).toContain("Hobart Owner not on file · Also Hobart Corp");
  });
});

describe("a brand answer says what it leaves out", () => {
  const page = recordedFes("get_brand");
  const tiles = recordedFes("list_brands");

  test("a brand page shows the directory's note", () => {
    expect(text(card(page))).toContain("No Hobart service list is on file");
  });

  test("why nobody is on the brand's own list is said where the list would be", () => {
    const why = 'No Hobart service list is on file, so no company reads "Listed by Hobart".';
    expect(text(card(page))).toContain(`Listed by Hobart 0 ${why} Company says it services`);
    expect(text(card(page)).split(why)).toHaveLength(2);

    const listedBy = page.output.servicers.companySays.slice(0, 1);
    const listed = { ...page.output, servicers: { ...page.output.servicers, listedBy } };
    expect(text(card({ ...page, output: listed }))).toMatch(/Dealers.*No Hobart service list is on file/);
  });

  test("a brand page for one state says which", () => {
    expect(text(card(page))).toContain("Showing results for CA only.");
    expect(text(card({ ...page, input: { slug: "hobart", state: "ca" } }))).toContain("Showing results for CA only.");
    expect(text(card({ ...page, input: { slug: "hobart" } }))).not.toContain("Showing results for");
  });

  test("brand tiles say when more match", () => {
    expect(text(card(tiles))).not.toContain("More brands match");
    const cut = { ...tiles, output: { ...tiles.output, hasMore: true } };
    expect(text(card(cut))).toContain("More brands match. Ask to narrow it down.");
  });
});
