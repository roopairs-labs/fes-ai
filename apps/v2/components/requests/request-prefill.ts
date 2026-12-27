import { askedBrand } from "@whirl/backend/convex/fes/provenance";
import type { FesResultFor, FesToolOutput } from "@whirl/backend/convex/fes/schemas";
import type { LocatorResult } from "@whirl/backend/convex/fes/locatorTypes";
import { LIMITS, type ServiceRequestCompany } from "@whirl/backend/convex/serviceRequests/validators";

import type { RequestPrefill } from "./request-service-form";

/* What a search result can honestly hand the Request service form: the
   equipment kind, brand and ZIP the search itself was given. Only the tool's own structured
   input counts. A Service Company's address, a ZIP a place name was geocoded
   to, and words in a free-text query never become the service ZIP or the
   equipment, because none of them say where the job is. */

const SEARCH_ZIP = /^\d{5}$/;

function zipOf(value: unknown): string | undefined {
  return typeof value === "string" && SEARCH_ZIP.test(value) ? value : undefined;
}

function nearZip(near: unknown): string | undefined {
  return typeof near === "object" && near !== null ? zipOf((near as { zip?: unknown }).zip) : undefined;
}

function compact(prefill: RequestPrefill): RequestPrefill | undefined {
  const kept = Object.fromEntries(Object.entries(prefill).filter(([, value]) => value)) as RequestPrefill;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** Equipment, brand and ZIP from a FES Directory search (nearby, search_companies, find_by_brand). */
export function listingRequestPrefill(result: FesResultFor<"fes_listings">): RequestPrefill | undefined {
  // New cards keep the flat tool input. Older saved searches used near.zip.
  const zip = zipOf(result.input.zip) ?? nearZip(result.input.near);
  // Nearby lists by distance, not brand. Only the form uses this context.
  const raw = result.tool === "nearby" ? result.input.equipmentBrand : askedBrand(result);
  const brand = typeof raw === "string" ? raw.trim() : "";
  // The kind of equipment the model was told to pass for the form (never a filter).
  const rawEquipment = (result.input as { equipment?: unknown }).equipment;
  const equipment = typeof rawEquipment === "string" ? rawEquipment.trim() : "";
  return compact({
    equipment: equipment.length <= LIMITS.equipment ? equipment : undefined,
    brand: brand.length <= LIMITS.brand ? brand : undefined,
    zip,
  });
}

/** The company on a get_company card, or null when the directory lists it as something other than a Service Company. */
export function profileCompany({
  company,
  contacts,
  locations,
}: FesToolOutput<"get_company">): ServiceRequestCompany | null {
  const { name, slug, types, listedBy } = company;
  if (types.length > 0 && !types.includes("Service Companies")) return null;
  const phone = [...contacts, ...locations].find((entry) => entry.phone)?.phone;
  return {
    name,
    slug,
    source: "fes",
    ...(phone ? { phone } : {}),
    ...(listedBy.length > 0 ? { sourceLabel: `Listed by ${listedBy.join(", ")}` } : {}),
  };
}

/** Brand and ZIP from a public locator search. A place search has no ZIP to give. */
export function locatorRequestPrefill(result: LocatorResult): RequestPrefill | undefined {
  return compact({ brand: result.output.brand.trim(), zip: zipOf(result.input.zip) });
}
