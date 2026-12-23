"use client";

import { useEffect, useMemo } from "react";
import { useAction } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { requestCompanyLocations, useCompanyLocations } from "@/lib/fes-locations";
import { pickLocation, type FesMapView, type LngLat } from "./map-view";

/** A company's pin: a point, `null` when nothing is mapped, or `undefined`
 *  while the lookup is still running (or hasn't been asked for). */
export type CompanyPoints = ReadonlyMap<string, LngLat | null | undefined>;

/* Where each company in a view sits. Points from the tool result win; the
   rest come from profile lookups that `useLocateCompanies` starts. */
export function useCompanyPoints(view: FesMapView): CompanyPoints {
  const locations = useCompanyLocations();
  return useMemo(() => {
    const points = new Map<string, LngLat | null | undefined>();
    for (const company of view.companies) {
      if (company.point || company.external) {
        points.set(company.slug, company.point);
        continue;
      }
      const entry = locations.get(company.slug);
      if (!entry || entry.status === "loading") points.set(company.slug, undefined);
      else if (entry.status === "failed") points.set(company.slug, null);
      else {
        points.set(
          company.slug,
          pickLocation(entry.locations, { origin: view.origin, place: company.place }),
        );
      }
    }
    return points;
  }, [view, locations]);
}

/** Start the profile lookups for a view's unpinned companies. */
export function useLocateCompanies(view: FesMapView): void {
  const load = useAction(api.fes.actions.getCompany);
  const slugs = view.companies
    .filter((company) => !company.point && !company.external)
    .map((company) => company.slug)
    .join("\n");

  useEffect(() => {
    if (!slugs) return;
    requestCompanyLocations(slugs.split("\n"), load);
  }, [slugs, load]);
}
