"use client";

import type { FesMapView } from "./map-view";
import { useLocateCompanies } from "./use-company-points";

/* Renders nothing: mounting it starts the location lookups for a view. A
   component rather than a bare hook so cards rendered without a Convex
   client (tests, the /debug gallery) can simply leave it out. */
export function LocateCompanies({ view }: { view: FesMapView }) {
  useLocateCompanies(view);
  return null;
}
