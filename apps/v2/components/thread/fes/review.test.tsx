// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompanyLocation, FesResultFor } from "@whirl/backend/convex/fes/schemas";
import type { LocatorResult } from "@whirl/backend/convex/fes/locatorTypes";

import { FES_FIXTURES, FES_PROFILE_FIXTURE } from "@/test/fixtures/fes";
import { LOCATOR_FIXTURES } from "@/test/fixtures/fes-locator";
import {
  companyLocationEntry,
  requestCompanyLocations,
  resetCompanyLocations,
  type LoadCompany,
} from "@/lib/fes-locations";
import { createModalStack } from "@/lib/modal-stack";
import { ListingRow } from "./listing-row";
import { LocatorResults } from "./locator-results";
import { clusterClickAction } from "./map/map-clusters";
import { nextLoadState, probeWebGL, shouldAutoFrame } from "./map/map-load";
import { UnmappedFooter } from "./map/map-panel";
import { mapViewFromCoverage, mapViewFromListings, pickLocation } from "./map/map-view";
import { pointFor } from "./map/use-company-points";
import { SelectedCompanyCard } from "./map/selected-company-card";

/* Review findings on the results map, the short list and the panels. */

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

function fes(id: string) {
  const found = FES_FIXTURES.find((entry) => entry.id === id);
  if (!found?.phase.fes) throw new Error(`no fixture ${id}`);
  return found.phase.fes;
}

function locator(id: string): LocatorResult {
  const found = LOCATOR_FIXTURES.find((entry) => entry.id === id);
  if (!found?.phase.fes) throw new Error(`no fixture ${id}`);
  return found.phase.fes as LocatorResult;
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

beforeEach(() => resetCompanyLocations());

describe("location lookup queue (9, 10)", () => {
  function blockingLoad() {
    const asked: string[] = [];
    const waiting: (() => void)[] = [];
    let inFlight = 0;
    let peak = 0;
    const load: LoadCompany = async ({ slug }) => {
      asked.push(slug);
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => waiting.push(resolve));
      inFlight--;
      return { ok: true, profile: { ...FES_PROFILE_FIXTURE, company: { ...FES_PROFILE_FIXTURE.company, slug } } };
    };
    const releaseAll = async () => {
      for (let i = 0; i < 20; i++) {
        while (waiting.length) waiting.shift()!();
        await flush();
      }
    };
    return { load, asked, releaseAll, peak: () => peak };
  }

  test("at most 4 lookups run at once across every caller", async () => {
    const rig = blockingLoad();
    requestCompanyLocations(["a", "b", "c", "d"], rig.load);
    requestCompanyLocations(["e", "f", "g", "h"], rig.load);
    await flush();
    expect(rig.peak()).toBeLessThanOrEqual(4);
    await rig.releaseAll();
    expect(rig.asked.sort()).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
  });

  test("closing a view drops its queued lookups", async () => {
    const rig = blockingLoad();
    const release = requestCompanyLocations(["a", "b", "c", "d", "e", "f"], rig.load);
    await flush();
    release();
    await rig.releaseAll();
    expect(rig.asked).toHaveLength(4);
    expect(companyLocationEntry("f")).toBeUndefined();
  });

  test("an open view's pins are never evicted", async () => {
    const load: LoadCompany = async ({ slug }) => ({
      ok: true,
      profile: { ...FES_PROFILE_FIXTURE, company: { ...FES_PROFILE_FIXTURE.company, slug } },
    });
    requestCompanyLocations(["keep"], load);
    for (let i = 0; i < 5; i++) await flush();
    for (let batch = 0; batch < 6; batch++) {
      const slugs = Array.from({ length: 40 }, (_, i) => `other-${batch}-${i}`);
      const release = requestCompanyLocations(slugs, load);
      for (let i = 0; i < 30; i++) await flush();
      release();
    }
    expect(companyLocationEntry("keep")?.status).toBe("ready");
  });
});

describe("failed lookups vs no coordinates (20)", () => {
  test("a failed lookup is its own state", () => {
    const company = { slug: "x", name: "X", place: null, miles: null, point: null, types: [], phone: null };
    expect(pointFor(company, { status: "failed" }, null)).toBe("failed");
    expect(pointFor(company, { status: "ready", locations: [], profile: FES_PROFILE_FIXTURE }, null)).toBeNull();
    expect(pointFor(company, undefined, null)).toBeUndefined();
  });

  test("the row says the lookup failed and offers a retry", () => {
    const card = (fes("listings-one") as FesResultFor<"fes_listings">).output.results[0]!;
    const out = text(
      renderToStaticMarkup(
        <ListingRow card={card} index={1} selected={false} scrollIntoView={false} unmapped={false} lookupFailed onRetry={() => {}} onSelect={() => {}} onOpenProfile={() => {}} />,
      ),
    );
    expect(out).toContain("Couldn't look up the location");
    expect(out).toContain("Try again");
    expect(out).not.toContain("Location not mapped");
  });
});

describe("accessible names (21)", () => {
  test("Open profile names the company", () => {
    const card = (fes("listings-one") as FesResultFor<"fes_listings">).output.results[0]!;
    const row = renderToStaticMarkup(
      <ListingRow card={card} index={1} selected={false} scrollIntoView={false} unmapped={false} onSelect={() => {}} onOpenProfile={() => {}} />,
    );
    expect(row).toContain(`aria-label="Open profile for ${card.name}"`);
    const view = mapViewFromListings(fes("listings-one") as FesResultFor<"fes_listings">, "v");
    const selected = renderToStaticMarkup(
      <SelectedCompanyCard company={view.companies[0]!} index={1} mapped view={view} onDismiss={() => {}} />,
    );
    expect(selected).toContain(`aria-label="Open profile for ${card.name}"`);
  });
});

describe("which branch gets the pin (14)", () => {
  test("the card's city matches only in its own state", () => {
    const ne = location({ id: "ne", address: "1 Main St, Fremont, NE 68025", lat: 41.43, lng: -96.49 });
    const ca = location({ id: "ca", address: "2 Main St, Fremont, CA 94538", lat: 37.55, lng: -121.98 });
    expect(pickLocation([ne, ca], { place: "Fremont, CA" })).toEqual({ lat: 37.55, lng: -121.98 });
  });

  test("distance wraps around the antimeridian", () => {
    const west = location({ id: "w", lat: 0, lng: -179.9 });
    const far = location({ id: "f", lat: 0, lng: 170 });
    expect(pickLocation([far, west], { origin: { lat: 0, lng: 179.9 } })).toEqual({ lat: 0, lng: -179.9 });
  });

  test("a coverage check keeps its location context: the nearest branch, else the asked place", () => {
    const result = fes("coverage-unknown") as FesResultFor<"fes_coverage">;
    expect(mapViewFromCoverage(result, "v")?.companies[0]?.place).toBe("Hayward, CA");
    const asked = { ...result, input: { ...result.input, place: "Oakland, CA" }, output: { ...result.output, nearestBranch: null } };
    expect(mapViewFromCoverage(asked, "v")?.companies[0]?.place).toBe("Oakland, CA");
  });
});

describe("bad origin (15)", () => {
  test("an out-of-range origin is dropped instead of reaching MapLibre", () => {
    const result = fes("listings-one") as FesResultFor<"fes_listings">;
    if (result.tool !== "nearby") throw new Error("fixture");
    const bad = { ...result, output: { ...result.output, origin: { ...result.output.origin, lat: 91 } } };
    expect(mapViewFromListings(bad, "v").origin).toBeNull();
  });
});

describe("locator display (8, 16, 17)", () => {
  test("every source failing says the search could not be completed", () => {
    const out = text(renderToStaticMarkup(<LocatorResults result={locator("locator-all-failed")} animate={false} />));
    expect(out).toContain("The search could not be completed");
    expect(out).not.toContain("No Service Companies found");
  });

  test("duplicate rows in a saved answer show once, and em dashes never render", () => {
    const base = locator("locator-mixed");
    const row = { ...base.output.results[0]!, name: "Sunset \u2014 Refrigeration" };
    const result = { ...base, output: { ...base.output, results: [row, row] } };
    const markup = renderToStaticMarkup(<LocatorResults result={result} animate={false} />);
    expect(markup.match(/data-slug=/g)?.length).toBe(1);
    expect(markup).not.toContain("\u2014");
  });
});

describe("map loading (12, 22, 11)", () => {
  test("a successful load clears an early error; only the deadline or no WebGL is fatal", () => {
    let state = nextLoadState("loading", "error");
    expect(state).toBe("loading");
    state = nextLoadState(state, "load");
    expect(state).toBe("ready");
    expect(nextLoadState("loading", "deadline")).toBe("failed");
    expect(nextLoadState("ready", "deadline")).toBe("ready");
    expect(nextLoadState("failed", "load")).toBe("ready");
  });

  test("the WebGL probe makes one context and releases it", () => {
    const asked: string[] = [];
    let lost = 0;
    const canvas = {
      getContext(kind: string) {
        asked.push(kind);
        return { getExtension: () => ({ loseContext: () => void lost++ }) };
      },
    };
    expect(probeWebGL(() => canvas)).toBe(true);
    expect(asked).toEqual(["webgl2"]);
    expect(lost).toBe(1);
  });

  test("a pick from the list stops the pending auto-fit", () => {
    expect(shouldAutoFrame({ userMoved: false, selectedFrom: null })).toBe(true);
    expect(shouldAutoFrame({ userMoved: false, selectedFrom: "list" })).toBe(false);
    expect(shouldAutoFrame({ userMoved: true, selectedFrom: null })).toBe(false);
  });
});

describe("coincident pins (18)", () => {
  test("a bubble that cannot split any further lists its companies instead of zooming", () => {
    expect(clusterClickAction({ expansionZoom: 12, maxZoom: 18 })).toBe("zoom");
    expect(clusterClickAction({ expansionZoom: 19, maxZoom: 18 })).toBe("list");
    expect(clusterClickAction({ expansionZoom: 18, maxZoom: 18, currentZoom: 18 })).toBe("list");
  });
});

describe("unmapped footer (19)", () => {
  test("a long list scrolls instead of squeezing the map", () => {
    const companies = Array.from({ length: 30 }, (_, i) => ({ slug: `s${i}`, name: `Company ${i}` }));
    const markup = renderToStaticMarkup(<UnmappedFooter unmapped={companies} failed={[]} onPick={() => {}} onRetry={() => {}} />);
    expect(markup).toContain("overflow-y-auto");
    expect(markup).toMatch(/max-h-/);
  });
});

describe("one modal stack (13)", () => {
  function fakeDoc() {
    const children = [{ inert: false, id: "app" }];
    return { body: { style: { overflow: "auto" }, children }, children };
  }

  test("scroll lock and inert follow the top modal, whatever order they close in", () => {
    const doc = fakeDoc();
    const stack = createModalStack(doc);
    const map = { inert: false, id: "map" };
    const profile = { inert: false, id: "profile" };
    doc.children.push(map);
    const popMap = stack.push(map);
    expect(doc.body.style.overflow).toBe("hidden");
    expect(doc.children[0]!.inert).toBe(true);
    doc.children.push(profile);
    const popProfile = stack.push(profile);
    expect(map.inert).toBe(true);
    expect(profile.inert).toBe(false);
    popMap(); // the map's exit animation ends after the profile opened
    expect(doc.body.style.overflow).toBe("hidden");
    expect(profile.inert).toBe(false);
    popProfile();
    expect(doc.body.style.overflow).toBe("auto");
    expect(doc.children[0]!.inert).toBe(false);
  });
});
