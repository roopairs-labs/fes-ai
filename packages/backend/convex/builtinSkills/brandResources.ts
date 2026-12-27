/**
 * Manufacturer self-help links for the parts playbook: each brand's own
 * parts, manuals, service locator and warranty pages.
 *
 * Rules for this table:
 * - Every URL is on the manufacturer's own domain (BRAND_DOMAINS) and
 *   returned HTTP 200 when checked on `verifiedAt`. Recheck with
 *   `bun scripts/verify-fm-brand-urls.ts` before editing, and open the links
 *   it lists as "by hand" in a browser yourself.
 * - Never add a third-party parts retailer. A field with no page on the
 *   manufacturer's own domain stays null; the playbook then sends the user to
 *   the manuals or the service locator instead.
 */

export type BrandResource = {
  brand: string;
  /** The manufacturer's own domain; every URL below must be on it. */
  domain: string;
  /** Equipment the brand is best known for, to help match a user's unit. */
  equipment: string;
  parts: string | null;
  manuals: string | null;
  serviceLocator: string | null;
  warranty: string | null;
};

export const BRAND_RESOURCES_VERIFIED_AT = "2026-12-23";

export const BRAND_RESOURCES: readonly BrandResource[] = [
  {
    brand: "Hobart",
    domain: "hobartcorp.com",
    equipment: "dishwashers, slicers, mixers, food prep",
    parts: "https://www.hobartcorp.com/commercial-parts",
    manuals: "https://www.hobartcorp.com/service/customer-manuals-portal",
    serviceLocator: "https://www.hobartcorp.com/service",
    warranty: "https://www.hobartcorp.com/registration",
  },
  {
    brand: "Vulcan",
    domain: "vulcanequipment.com",
    equipment: "ranges, griddles, charbroilers, fryers, ovens",
    parts: "https://www.vulcanequipment.com/service",
    manuals: "https://www.vulcanequipment.com/resource-center",
    serviceLocator: "https://www.vulcanequipment.com/service",
    warranty: "https://www.vulcanequipment.com/register-equipment",
  },
  {
    brand: "True",
    domain: "truemfg.com",
    equipment: "reach-in and undercounter refrigeration",
    parts: "https://www.truemfg.com/support/parts/",
    manuals: "https://www.truemfg.com/support/manuals/",
    serviceLocator: "https://www.truemfg.com/support/service-locator/",
    warranty: "https://www.truemfg.com/support/warranty/",
  },
  {
    brand: "Hoshizaki",
    domain: "hoshizakiamerica.com",
    equipment: "ice machines, refrigeration",
    parts: "https://www.hoshizakiamerica.com/support/parts-manual-lookup/",
    manuals: "https://www.hoshizakiamerica.com/support/manuals/",
    serviceLocator: "https://www.hoshizakiamerica.com/locate-service-rep/",
    warranty: "https://www.hoshizakiamerica.com/support/warranty/",
  },
  {
    brand: "Manitowoc",
    domain: "manitowocice.com",
    equipment: "ice machines",
    parts: null,
    manuals: "https://www.manitowocice.com/Downloads",
    serviceLocator: "https://www.manitowocice.com/Service/Service-Locator",
    warranty: "https://www.manitowocice.com/Service/Warranty",
  },
  {
    brand: "Scotsman",
    domain: "scotsman-ice.com",
    equipment: "ice machines",
    parts: "https://www.scotsman-ice.com/service/Parts_Breakdown.htm",
    manuals: "https://www.scotsman-ice.com/service/",
    serviceLocator: "https://www.scotsman-ice.com/locators/ServiceDealer/",
    warranty: null,
  },
  {
    brand: "Rational",
    domain: "rational-online.com",
    equipment: "combi ovens",
    parts: null,
    manuals:
      "https://www.rational-online.com/en_us/customercare/downloads/documents/",
    serviceLocator:
      "https://www.rational-online.com/en_us/customercare/rational-service-partner/",
    warranty:
      "https://www.rational-online.com/en_us/customercare/downloads/manufacturer-warranty-statement/",
  },
  {
    brand: "Alto-Shaam",
    domain: "alto-shaam.com",
    equipment: "combi ovens, cook and hold, hot holding",
    parts: "https://www.alto-shaam.com/en/customer-support/parts",
    manuals: "https://www.alto-shaam.com/en/resources",
    serviceLocator: "https://www.alto-shaam.com/en/customer-support/request-service",
    warranty:
      "https://www.alto-shaam.com/en/customer-support/warranty-registration",
  },
  {
    brand: "Pitco",
    domain: "pitco.com",
    equipment: "fryers",
    parts: "https://www.pitco.com/parts/",
    manuals: "https://www.pitco.com/support-docs/",
    serviceLocator: "https://www.pitco.com/service/",
    warranty: null,
  },
  {
    brand: "Frymaster",
    domain: "frymaster.com",
    equipment: "fryers",
    parts: "https://www.frymaster.com/service/parts-identification",
    manuals:
      "https://www.frymaster.com/service/manuals-bulletins-instructions-forms-etc",
    serviceLocator: "https://www.frymaster.com/service/service-locator",
    warranty: "https://www.frymaster.com/warranty-policy",
  },
  {
    brand: "Garland",
    domain: "garland-group.com",
    equipment: "ranges, griddles, broilers, clamshell grills",
    parts: "https://www.garland-group.com/service/parts",
    manuals: "https://www.garland-group.com/resources",
    serviceLocator: "https://www.garland-group.com/service/service-locator",
    warranty: "https://www.garland-group.com/service/warranty",
  },
  {
    brand: "Traulsen",
    domain: "traulsen.com",
    equipment: "reach-in refrigeration and freezers",
    parts: "https://www.traulsen.com/traulsen-parts-finder",
    manuals: "https://www.traulsen.com/service/owners-manuals",
    serviceLocator: "https://www.traulsen.com/service/service-parts",
    warranty: "https://www.traulsen.com/registertraulsen",
  },
  {
    brand: "Jackson",
    domain: "jacksonwws.com",
    equipment: "dishwashers and glasswashers",
    parts: null,
    manuals: "https://www.jacksonwws.com/support/resources/",
    serviceLocator: "https://www.jacksonwws.com/find-an-agent/",
    warranty: "https://www.jacksonwws.com/warranty-registration/",
  },
  {
    brand: "Cleveland",
    domain: "clevelandrange.com",
    equipment: "steamers, kettles, tilt skillets",
    parts: "https://www.clevelandrange.com/partsfactor/",
    manuals: "https://www.clevelandrange.com/document-resources/",
    serviceLocator: "https://www.clevelandrange.com/sales-service/",
    warranty: "https://www.clevelandrange.com/service-dispatch/",
  },
  {
    brand: "Southbend",
    domain: "southbendnc.com",
    equipment: "ranges, convection ovens, steamers",
    parts: "https://southbendnc.com/part-inquiry-2/",
    manuals: "https://southbendnc.com/resources/",
    serviceLocator: "https://southbendnc.com/service-and-parts/",
    warranty: "https://southbendnc.com/warranty-service-request/",
  },
];

/** Every domain a built-in skill may link to: the manufacturers' own. */
export const BRAND_DOMAINS: readonly string[] = BRAND_RESOURCES.map(
  (row) => row.domain,
);

/** True when `url` is https and its host is (a subdomain of) an allowed domain. */
export function isAllowedManufacturerUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return BRAND_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
}

/** Every non-null URL in the table, for checks and the verify script. */
export function brandResourceUrls(): string[] {
  return BRAND_RESOURCES.flatMap((row) =>
    [row.parts, row.manuals, row.serviceLocator, row.warranty].filter(
      (url): url is string => url !== null,
    ),
  );
}
