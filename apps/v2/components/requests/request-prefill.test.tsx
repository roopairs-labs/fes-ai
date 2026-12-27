// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";
import type { LocatorResult } from "@whirl/backend/convex/fes/locatorTypes";

import { mapViewFromListings } from "@/components/thread/fes/map/map-view";
import { FES_FIXTURES } from "@/test/fixtures/fes";
import { LOCATOR_FIXTURES } from "@/test/fixtures/fes-locator";
import { listingRequestPrefill, locatorRequestPrefill } from "./request-prefill";
import { RequestServiceForm } from "./request-service-form";

function listing(id: string): FesResultFor<"fes_listings"> {
  const phase = FES_FIXTURES.find((f) => f.id === id)!.phase;
  if (phase.kind !== "fes_listings" || !("fes" in phase) || !phase.fes) throw new Error(`No listings in ${id}`);
  return phase.fes as FesResultFor<"fes_listings">;
}

function locator(id: string): LocatorResult {
  const phase = LOCATOR_FIXTURES.find((f) => f.id === id)!.phase;
  if (phase.kind !== "fes_locator" || !("fes" in phase) || !phase.fes) throw new Error(`No locator result in ${id}`);
  return phase.fes as LocatorResult;
}

describe("request prefill from the search", () => {
  test("a nearby search hands over the ZIP it was asked about, not a company's", () => {
    const near = listing("listings-one");
    // The QA case: "Near ZIP 94538", with companies whose addresses carry other ZIPs.
    const qa = { ...near, input: { zip: "94538" } } as FesResultFor<"fes_listings">;
    expect(listingRequestPrefill(qa)).toEqual({ zip: "94538" });
    expect(listingRequestPrefill(near)).toEqual({ zip: "94539" });
  });

  test("nearby uses only explicit equipment context, never a company's brands", () => {
    const near = listing("listings-one");
    const prefill = (equipmentBrand: unknown) =>
      listingRequestPrefill({ ...near, input: { zip: "02108", equipmentBrand } });
    expect(prefill("  Hobart  ")).toEqual({ zip: "02108", brand: "Hobart" });
    for (const invalid of [undefined, null, 123, "  ", "x".repeat(81)]) {
      expect(prefill(invalid)).toEqual({ zip: "02108" });
    }
    expect(listingRequestPrefill({ ...near, input: { zip: "02108", brand: "Jackson" } })).toEqual({ zip: "02108" });
  });

  test("the equipment kind the search was told to carry fills the form; a free-text query never does", () => {
    const near = listing("listings-one");
    const prefill = (equipment: unknown) =>
      listingRequestPrefill({ ...near, input: { zip: "94538", equipmentBrand: "Hobart", equipment } });
    expect(prefill("  dishwasher ")).toEqual({ equipment: "dishwasher", brand: "Hobart", zip: "94538" });
    for (const invalid of [undefined, null, 7, "   ", "x".repeat(121)]) {
      expect(prefill(invalid)).toEqual({ brand: "Hobart", zip: "94538" });
    }
    const brand = { ...listing("listings-brand"), input: { brand: "Hobart", zip: "94538", equipment: "dishwasher" } };
    expect(listingRequestPrefill(brand as FesResultFor<"fes_listings">)).toEqual({
      equipment: "dishwasher",
      brand: "Hobart",
      zip: "94538",
    });
  });

  test("brand searches hand over the brand, and the ZIP only when the search was given one", () => {
    const hobart = listing("listings-brand");
    expect(listingRequestPrefill(hobart)).toEqual({ brand: "Hobart" });
    const nearZip = { ...hobart, input: { brand: "hobart", near: { zip: "94538" } } } as FesResultFor<"fes_listings">;
    expect(listingRequestPrefill(nearZip)).toEqual({ brand: "Hobart", zip: "94538" });
  });

  test("newly saved search inputs keep ZIP flat, before conversion to server arguments", () => {
    for (const id of ["listings-brand", "listings-search"]) {
      const input = { brand: "Hobart", zip: "94538" };
      const result = { ...listing(id), input } as FesResultFor<"fes_listings">;
      expect(listingRequestPrefill(result)).toEqual({ brand: "Hobart", zip: "94538" });
    }
  });

  test("a profile opened from the list or its map gets the same details as the rows", () => {
    const hobart = { ...listing("listings-brand"), input: { brand: "Hobart", zip: "94538" } } as FesResultFor<"fes_listings">;
    expect(mapViewFromListings(hobart, "map").requestPrefill).toEqual({ brand: "Hobart", zip: "94538" });
    expect(mapViewFromListings(listing("listings-search"), "map").requestPrefill).toBeUndefined();
  });

  test("a place or free-text search gives no ZIP and no equipment", () => {
    // query "walk-in cooler repair" near "Fresno, CA": neither is structured job detail.
    expect(listingRequestPrefill(listing("listings-search"))).toBeUndefined();
    const withBrand = {
      ...listing("listings-search"),
      input: { query: "dishwasher", brand: "Hobart", near: { zip: "94538" } },
    } as FesResultFor<"fes_listings">;
    expect(listingRequestPrefill(withBrand)).toEqual({ brand: "Hobart", zip: "94538" });
  });

  test("a malformed search ZIP is dropped rather than guessed", () => {
    const near = listing("listings-one");
    for (const zip of ["9453", "94538-1234x", 94538, null]) {
      expect(listingRequestPrefill({ ...near, input: { zip } } as FesResultFor<"fes_listings">)).toBeUndefined();
    }
  });

  test("a locator search gives its brand, and a ZIP only when it was searched by ZIP", () => {
    const mixed = locator("locator-mixed");
    expect(locatorRequestPrefill(mixed)).toEqual({ brand: "True", zip: "94122" });
    // A place search still reports the ZIP it was geocoded to; that is not where the job is.
    const byPlace: LocatorResult = { ...mixed, input: { brand: "True", place: "Sunset District" } };
    expect(locatorRequestPrefill(byPlace)).toEqual({ brand: "True" });
  });
});

describe("request form fields", () => {
  const company = { name: "Bay Cold Service", source: "fes" as const, slug: "bay-cold" };
  const markup = renderToStaticMarkup(
    <RequestServiceForm
      company={company}
      prefill={{ brand: "Hobart", zip: "94538" }}
      defaultContactName="Jo Tech"
      onSubmit={async () => {}}
      onCancel={() => {}}
    />,
  );
  const labelOf = (name: string) => {
    const match = markup.match(new RegExp(`<label[^>]*>((?:(?!</label>).)*?name="${name}"[^>]*>)`, "s"));
    if (!match) throw new Error(`No label for ${name}`);
    return match[1];
  };

  test("every field the request needs is marked, and the optional ones are not", () => {
    for (const name of ["equipment", "problem", "zip", "contactName", "contactPhone"]) {
      expect(labelOf(name)).toContain('aria-hidden="true"');
      expect(labelOf(name)).toMatch(/name="[a-zA-Z]+"[^>]* required=""|required=""[^>]*name=/);
    }
    for (const name of ["brand", "model", "siteName"]) {
      expect(labelOf(name)).not.toContain('aria-hidden="true"');
      expect(labelOf(name)).not.toContain('required=""');
    }
    expect(markup).toContain("* Required.");
  });

  test("urgency is marked and every option is a required radio", () => {
    const urgency = markup.match(/<fieldset class="flex flex-col[^"]*">([\s\S]*?)<\/fieldset>/)?.[1] ?? "";
    expect(urgency).toMatch(/<legend[^>]*>How urgent\?<span aria-hidden="true"/);
    const radios = urgency.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios.length).toBeGreaterThan(1);
    for (const radio of radios) expect(radio).toContain('required=""');
    expect(urgency).not.toContain('checked=""');
  });

  test("prefilled details land in editable fields; the contact phone stays empty", () => {
    expect(markup).toContain('value="Hobart"');
    expect(markup).toContain('value="94538"');
    expect(markup).toContain('value="Jo Tech"');
    expect(markup).toMatch(/name="contactPhone"[^>]*value=""/);
    expect(markup).not.toMatch(/<input[^>]*(readonly|readOnly)/);
  });
});
