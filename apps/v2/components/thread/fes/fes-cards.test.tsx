// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Hours } from "@whirl/backend/convex/fes/schemas";

import {
  FES_EMPTY_PROFILE_FIXTURE,
  FES_FIXTURES,
  FES_PROFILE_FIXTURE,
} from "@/test/fixtures/fes";
import { CompanyProfileView } from "./company-panel";
import { LocationRow } from "./company-rows";
import { FES_RENDERERS } from "./renderers";

/* Renders every fixture state to HTML through the same registry the thread
   uses, and checks what a person would see: the honest labels, the links,
   and that no state renders blank. */

function render(id: string): string {
  const fixture = FES_FIXTURES.find((entry) => entry.id === id);
  if (!fixture) throw new Error(`no fixture ${id}`);
  const renderer = FES_RENDERERS[fixture.phase.kind as keyof typeof FES_RENDERERS];
  const node = renderer({
    phase: fixture.phase,
    key: 0,
    animate: false,
    order: 0,
    messageTerminal: true,
  });
  return renderToStaticMarkup(<>{node}</>);
}

/** The one-card listing fixture with its card patched, rendered to text. */
function renderCardWith(patch: Record<string, unknown>): string {
  type Listing = { fes: { output: { results: Record<string, unknown>[] } } };
  const one = FES_FIXTURES.find((entry) => entry.id === "listings-one")!.phase as unknown as Listing;
  const results = [{ ...one.fes.output.results[0], ...patch }];
  const phase = { ...one, fes: { ...one.fes, output: { ...one.fes.output, results } } };
  const node = FES_RENDERERS.fes_listings({
    phase: phase as never,
    key: 0,
    animate: false,
    order: 0,
    messageTerminal: true,
  });
  return text(renderToStaticMarkup(<>{node}</>));
}

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

describe("every fixture renders something", () => {
  for (const fixture of FES_FIXTURES) {
    test(fixture.label, () => {
      const html = render(fixture.id);
      expect(html.length).toBeGreaterThan(40);
      expect(text(html)).not.toMatch(/\bverified\b|\bauthorized\b/i);
    });
  }
});

describe("listing cards", () => {
  test("streaming shows a busy skeleton", () => {
    expect(render("listings-streaming")).toContain('aria-busy="true"');
  });

  test("error shows the readable message", () => {
    expect(text(render("listings-error"))).toContain("FES Directory took too long to answer");
  });

  test("empty says so and keeps the server's note", () => {
    const out = text(render("listings-empty"));
    expect(out).toContain("No matches in our directory yet.");
    expect(out).toContain("No Parts Suppliers within 50 mi of 94539.");
  });

  test("one row: number, name, place, Listed by, coverage, hours, call and profile", () => {
    const html = render("listings-one");
    const out = text(html);
    expect(out).toContain("United Service Technologies");
    expect(out).toContain("Fremont, CA · 3.4 mi");
    expect(out).toContain("Listed by Jackson");
    expect(out).toContain("CFESA member");
    expect(out).toContain("Coverage not confirmed");
    expect(out).toContain("M - F 8:00a - 5:00p");
    expect(html).toContain('href="tel:5105550142"');
    expect(html).toContain('aria-label="Open profile for United Service Technologies"');
    expect(html).toContain('aria-pressed="false"');
    expect(out).toMatch(/^\s*Near 94539 \(Fremont, CA\) · 1 Service Company Map 1 United Service Technologies/);
    expect(out).not.toContain("Show all");
  });

  test("saved hours show as published, never as open or closed now", () => {
    // A phase is a snapshot: "open now" was true when it was saved, not when
    // it is read. With no time zone in the contract, the badge can't be
    // recomputed, so it isn't shown.
    const evidence = { label: "Company website", assertedBy: "company_says", source: null, sourceUrl: null, seenAt: null } as const;
    for (const openNow of ["open", "closed"] as const) {
      const hours: Hours = { state: "as_published", text: "M - F 8:00a - 5:00p", openNow, evidence };
      const out = renderCardWith({ hours });
      expect(out).toContain("M - F 8:00a - 5:00p");
      expect(out).not.toMatch(/Open now|Closed now/);
      const row = text(renderToStaticMarkup(<LocationRow location={{ ...FES_PROFILE_FIXTURE.locations[0], hours }} />));
      expect(row).not.toMatch(/Open now|Closed now/);
    }
  });

  test("many collapses past six and states missing hours", () => {
    const out = text(render("listings-many"));
    expect(out).toContain("8 Service Companies");
    expect(out).toContain("Show all 8");
    expect(out).toContain("Hours not confirmed");
    expect(out).toContain("Serves Alameda County, CA");
    expect(out).toContain("Hours on file for 1 of 8 results");
  });

  test("long name keeps its full title and says there is no phone", () => {
    const html = render("listings-long-name");
    expect(html).toContain('title="Pacific Coast Commercial Kitchen Equipment Service and Repair Specialists of Northern California"');
    expect(text(html)).toContain("No phone on file");
    expect(html).not.toContain("tel:");
  });

  test("brand search shows why each company matched, claims as claims", () => {
    const out = text(render("listings-brand"));
    expect(out).toContain("Hobart · 2 companies");
    expect(out).toContain("MAFSI rep list");
    expect(out).toContain("Company says");
    expect(out).not.toContain("Listed by Hobart");
  });

  test("third-party evidence never reads Listed by", () => {
    const withSource = { label: "Listed by Hobart", assertedBy: "third_party", source: "MAFSI rep list", sourceUrl: null, seenAt: null };
    const out = renderCardWith({ evidence: [withSource, { ...withSource, label: "Listed by Vulcan", source: null }] });
    expect(out).toContain("Per MAFSI rep list");
    expect(out).not.toContain("Listed by Hobart");
    expect(out).not.toContain("Listed by Vulcan");
  });

  test("search shows the query and the has-more hint", () => {
    const out = text(render("listings-search"));
    expect(out).toContain("“walk-in cooler repair”");
    expect(out).toContain("More companies match.");
  });
});

describe("coverage check", () => {
  test("unknown reads Coverage not confirmed and falls back to the slug name", () => {
    const out = text(render("coverage-unknown"));
    expect(out).toContain("East Bay Refrigeration");
    expect(out).toContain("Coverage not confirmed");
    expect(out).toContain("Nearest branch: Hayward, CA, about 9.8 mi");
  });

  test("covered states the reason and who said it", () => {
    const out = text(render("coverage-covered"));
    expect(out).toContain("Covers this area");
    expect(out).toContain("Serves Alameda County, CA");
    expect(out).toContain("Company says");
  });

  test("not listed with no branch", () => {
    const out = text(render("coverage-not-listed"));
    expect(out).toContain("Area listed doesn't include this ZIP");
    expect(out).toContain("No branch distance on file");
  });
});

describe("brands and compare", () => {
  test("brand tiles, empty list and brand page", () => {
    expect(text(render("brands-list"))).toContain("ITW Food Equipment Group");
    expect(text(render("brands-empty"))).toContain("No brands matched. Try another spelling");
    const page = text(render("brand-page"));
    expect(page).toContain("Listed by Jackson");
    expect(page).toContain("Company says it services");
    expect(page).toContain("Parts 0 None on file");
  });

  test("compare table uses the server's column heads", () => {
    const two = text(render("compare-two"));
    expect(two).toContain("United Service Technologies");
    expect(two).toContain("Brands in common");
    const four = render("compare-four");
    expect(text(four)).toContain("Bay Master Appliance");
    expect(four.match(/<th scope="col"/g)?.length).toBe(4);
  });
});

describe("company profile panel", () => {
  test("overview of a full profile", () => {
    const out = text(renderToStaticMarkup(<CompanyProfileView profile={FES_PROFILE_FIXTURE} />));
    for (const tab of ["Overview", "Brands and services", "Coverage and locations", "Credentials", "Company"]) {
      expect(out).toContain(tab);
    }
    expect(out).toContain("Hot-side equipment service");
    expect(out).toContain("Coverage not confirmed");
    expect(out).toContain("Hours not confirmed");
    expect(out).toContain("CFESA member, Listed by Jackson");
  });

  test("a profile with nothing on file says so instead of rendering blank", () => {
    const out = text(renderToStaticMarkup(<CompanyProfileView profile={FES_EMPTY_PROFILE_FIXTURE} />));
    expect(out).toContain("No description on file.");
    expect(out).toContain("No brands on file");
    expect(out).toContain("No public locations on file.");
  });

  test("summary card in the thread", () => {
    const out = text(render("company-full"));
    expect(out).toContain("2 locations · 3 brands");
  });
});

describe("location rows from real fes.directory shapes", () => {
  const base = {
    id: "loc",
    lng: null,
    lat: null,
    phone: null,
    hours: { state: "not_confirmed" as const, text: "Hours not confirmed" as const },
  };

  test("lowercase kinds: headquarters reads HQ, branches carry no badge", () => {
    const hq = text(renderToStaticMarkup(<LocationRow location={{ ...base, kind: "headquarters", address: "17806 Murphy Parkway, Lathrop, CA 95330" }} />));
    expect(hq).toContain("HQ");
    expect(hq).not.toContain("headquarters");
    const branch = text(renderToStaticMarkup(<LocationRow location={{ ...base, kind: "branch", address: "Fremont, CA" }} />));
    expect(branch).not.toContain("branch");
  });

  test("a location with no address says so and offers no directions", () => {
    const out = text(renderToStaticMarkup(<LocationRow location={{ ...base, kind: "branch", address: null }} />));
    expect(out).toContain("Address not on file");
    expect(out).not.toContain("Directions");
  });
});
