// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompanyLocation, FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { FES_FIXTURES, FES_PROFILE_FIXTURE } from "@/test/fixtures/fes";
import {
  cachedCompanyProfile,
  requestCompanyLocations,
  resetCompanyLocations,
  type LoadCompany,
} from "@/lib/fes-locations";
import { FES_RENDERERS } from "../renderers";
import { ListingRow } from "../listing-row";
import {
  countLabel,
  mapViewFromCompare,
  mapViewFromCoverage,
  mapViewFromListings,
  pickLocation,
} from "./map-view";
import { SelectedCompanyCard } from "./selected-company-card";

/* The results map: what each FES answer pins, which location wins, the
   lookup cache, and what the short list shows while and after it looks. */

function fixture(id: string) {
  const found = FES_FIXTURES.find((entry) => entry.id === id);
  if (!found?.phase.fes) throw new Error(`no fixture ${id}`);
  return found.phase.fes;
}

function render(id: string): string {
  const found = FES_FIXTURES.find((entry) => entry.id === id)!;
  const renderer = FES_RENDERERS[found.phase.kind as keyof typeof FES_RENDERERS];
  return renderToStaticMarkup(
    <>{renderer({ phase: found.phase, key: 0, animate: false, order: 0, messageTerminal: true, messageId: "m1", phaseIndex: 0 })}</>,
  );
}

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

function location(fields: Partial<CompanyLocation>): CompanyLocation {
  return {
    id: "loc",
    kind: "branch",
    address: null,
    lng: null,
    lat: null,
    phone: null,
    hours: { state: "not_confirmed", text: "Hours not confirmed" },
    ...fields,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => resetCompanyLocations());

describe("map views", () => {
  test("nearby keeps the searched place and every company in list order", () => {
    const view = mapViewFromListings(fixture("listings-many") as FesResultFor<"fes_listings">, "v1");
    expect(view.heading).toBe("Near 94539 (Fremont, CA)");
    expect(view.origin).toEqual({ label: "94539 (Fremont, CA)", lng: -121.92, lat: 37.53 });
    expect(view.companies.map((company) => company.slug).slice(0, 2)).toEqual([
      "united-service-technologies",
      "east-bay-refrigeration",
    ]);
    expect(view.companies).toHaveLength(8);
    // The directory sends no card coordinates today, so every pin is looked up.
    expect(view.companies.every((company) => company.point === null)).toBe(true);
  });

  test("coordinates on a card become its pin; empty or zeroed ones don't", () => {
    const base = fixture("listings-one") as Extract<FesResultFor<"fes_listings">, { tool: "nearby" }>;
    const card = base.output.results[0];
    const result = {
      ...base,
      output: {
        ...base.output,
        results: [
          { ...card, slug: "a", lat: 37.5, lng: -121.9 },
          { ...card, slug: "b", lat: 0, lng: 0 },
          { ...card, slug: "c", lat: null, lng: null },
          { ...card, slug: "d", lat: 120, lng: -121.9 },
        ],
      },
    };
    const points = mapViewFromListings(result, "v").companies.map((company) => company.point);
    expect(points).toEqual([{ lat: 37.5, lng: -121.9 }, null, null, null]);
  });

  test("coverage and compare answers map their companies too", () => {
    const coverage = mapViewFromCoverage(fixture("coverage-unknown") as FesResultFor<"fes_coverage">, "c");
    expect(coverage?.companies.map((company) => company.name)).toEqual(["East Bay Refrigeration"]);
    const compare = mapViewFromCompare(fixture("compare-two") as FesResultFor<"fes_compare">, "k");
    expect(compare?.companies).toHaveLength(2);
    expect(compare?.heading).toBe("Compared Service Companies");
  });

  test("counts say Service Companies only when every result is one", () => {
    expect(countLabel([{ types: ["Service Companies"] }])).toBe("1 Service Company");
    expect(countLabel([{ types: ["Service Companies"] }, { types: ["Service Companies", "Parts Suppliers"] }])).toBe(
      "2 Service Companies",
    );
    expect(countLabel([{ types: ["Service Companies"] }, { types: ["Manufacturer Reps"] }])).toBe("2 companies");
  });
});

describe("which location gets the pin", () => {
  const hq = location({ id: "hq", kind: "headquarters", address: "1 Main St, Sacramento, CA", lat: 38.58, lng: -121.49 });
  const fremont = location({ id: "f", address: "40 Auto Mall Pkwy, Fremont, CA", lat: 37.5, lng: -121.97 });
  const fresno = location({ id: "z", address: "9 Blackstone Ave, Fresno, CA", lat: 36.75, lng: -119.79 });
  const unmapped = location({ id: "u", address: "Somewhere" });

  test("nearest to the searched place", () => {
    expect(pickLocation([hq, fresno, fremont], { origin: { lat: 37.53, lng: -121.92 } })).toEqual({ lat: 37.5, lng: -121.97 });
  });

  test("the card's city, then the headquarters, then the first", () => {
    expect(pickLocation([hq, fresno, fremont], { place: "Fresno, CA" })).toEqual({ lat: 36.75, lng: -119.79 });
    expect(pickLocation([fremont, hq], { place: "Reno, NV" })).toEqual({ lat: 38.58, lng: -121.49 });
    expect(pickLocation([unmapped, fremont])).toEqual({ lat: 37.5, lng: -121.97 });
  });

  test("nothing with coordinates means nothing to pin", () => {
    expect(pickLocation([unmapped])).toBeNull();
    expect(pickLocation([])).toBeNull();
  });
});

describe("location lookups", () => {
  test("each company is looked up once, a few at a time, and keeps its profile", async () => {
    const asked: string[] = [];
    let inFlight = 0;
    let peak = 0;
    const load: LoadCompany = async ({ slug }) => {
      asked.push(slug);
      inFlight++;
      peak = Math.max(peak, inFlight);
      await flush();
      inFlight--;
      return { ok: true, profile: { ...FES_PROFILE_FIXTURE, company: { ...FES_PROFILE_FIXTURE.company, slug } } };
    };
    const slugs = ["a", "b", "c", "d", "e", "f", "a"];
    requestCompanyLocations(slugs, load);
    requestCompanyLocations(slugs, load);
    for (let i = 0; i < 10; i++) await flush();
    expect(asked.sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(peak).toBeLessThanOrEqual(4);
    expect(cachedCompanyProfile("c")?.company.slug).toBe("c");
  });

  test("a failed lookup is tried again next time", async () => {
    let calls = 0;
    const load: LoadCompany = async () => {
      calls++;
      return calls === 1 ? { ok: false, error: "FES Directory took too long to answer." } : { ok: true, profile: FES_PROFILE_FIXTURE };
    };
    requestCompanyLocations(["x"], load);
    await flush();
    expect(cachedCompanyProfile("x")).toBeUndefined();
    requestCompanyLocations(["x"], load);
    await flush();
    expect(calls).toBe(2);
    expect(cachedCompanyProfile("x")).toBeDefined();
  });
});

describe("the short list beside the map", () => {
  test("rows are numbered like the pins and offer the map", () => {
    const html = render("listings-many");
    const out = text(html);
    expect(out).toContain("8 Service Companies Map");
    expect(out).toMatch(/ 1 United Service Technologies .* 2 East Bay Refrigeration .* 3 Pacific Coast/);
    expect(html.match(/<li data-slug=/g)?.length).toBe(6);
    expect(out).not.toContain("Location not mapped");
  });

  test("a company with no location on file says Location not mapped", async () => {
    const noLocations = { ...FES_PROFILE_FIXTURE, locations: [location({ address: "PO Box 12" })] };
    requestCompanyLocations(["united-service-technologies"], async () => ({ ok: true, profile: noLocations }));
    await flush();
    const out = text(render("listings-one"));
    expect(out).toContain("Location not mapped");
    expect(out).toContain("Listed by Jackson");
    expect(out).toContain("Coverage not confirmed");
  });

  test("a row keeps the honest labels and never claims open or closed", () => {
    const card = (fixture("listings-one") as Extract<FesResultFor<"fes_listings">, { tool: "nearby" }>).output.results[0];
    const html = renderToStaticMarkup(
      <ListingRow card={card} index={1} selected scrollIntoView={false} unmapped onSelect={() => {}} onOpenProfile={() => {}} />,
    );
    const out = text(html);
    expect(html).toContain('aria-pressed="true"');
    expect(out).toContain("M - F 8:00a - 5:00p");
    expect(out).not.toMatch(/Open now|Closed now|\bverified\b|\bauthorized\b/i);
    expect(out).not.toMatch(/\bshops?\b|\btools?\b/i);
  });

  test("coverage and compare cards can show their companies on the map", () => {
    expect(text(render("coverage-unknown"))).toContain("Show on map");
    expect(text(render("compare-two"))).toContain("Show on map");
  });

  test("the selected company card on the map: call and open profile", () => {
    const view = mapViewFromListings(fixture("listings-one") as FesResultFor<"fes_listings">, "v");
    const company = view.companies[0];
    const mapped = text(renderToStaticMarkup(<SelectedCompanyCard company={company} index={1} mapped view={view} onDismiss={() => {}} />));
    expect(mapped).toContain("United Service Technologies");
    expect(mapped).toContain("Fremont, CA · 3.4 mi");
    expect(mapped).toContain("Call");
    expect(mapped).toContain("Open profile");
    const unmapped = text(
      renderToStaticMarkup(<SelectedCompanyCard company={company} index={1} mapped={false} view={view} onDismiss={() => {}} />),
    );
    expect(unmapped).toContain("Location not mapped");
  });
});
