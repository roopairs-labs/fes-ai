import type {
  BrandCompany,
  CompanyCard,
  Evidence,
  FesResult,
  FesToolOutput,
} from "@whirl/backend/convex/fes/schemas";
import type { MessagePhase } from "@/lib/messages";

/* FES result fixtures, shaped like docs/fes/fes-mcp-contract.json and the
   recorded exchanges in docs/fes/mcp-transcripts (real names from the
   22 Dec 2026 data pull). Each entry is a whole message phase, so the gallery and the render
   tests go through the same registry the thread uses. Backend tests parse
   every `fes` payload with the zod contract, so a fixture can't drift from
   what the client accepts. */

const JACKSON: Evidence = {
  label: "Listed by Jackson",
  assertedBy: "issuer",
  source: "jackson_wws",
  sourceUrl: "https://www.jacksonwws.com/service-locator",
  seenAt: "2026-12-21",
};

const COMPANY_SAYS_HOBART: Evidence = {
  label: "Company says",
  assertedBy: "company_says",
  source: "company_site",
  sourceUrl: "https://www.baymasterappliance.com",
  seenAt: "2026-12-18",
};

const MAFSI: Evidence = {
  label: "MAFSI rep list",
  assertedBy: "issuer",
  source: "mafsi",
  sourceUrl: "https://www.mafsi.org",
  seenAt: "2026-12-20",
};

const CFESA: Evidence = {
  label: "CFESA member",
  assertedBy: "issuer",
  source: "cfesa",
  sourceUrl: "https://www.cfesa.com",
  seenAt: "2026-12-19",
};

const NOT_CONFIRMED = {
  state: "unknown" as const,
  reason: "Coverage not confirmed",
  via: null,
  evidence: null,
};

function card(fields: Partial<CompanyCard> & Pick<CompanyCard, "slug" | "name">): CompanyCard {
  return {
    types: ["Service Companies"],
    url: `https://fes.directory/${fields.slug}`,
    place: null,
    miles: null,
    phone: null,
    listedBy: [],
    cfesa: false,
    brands: [],
    ...fields,
  };
}

const UST = card({
  slug: "united-service-technologies",
  name: "United Service Technologies",
  place: "Fremont, CA",
  miles: 3.4,
  phone: "(510) 555-0142",
  listedBy: ["Jackson"],
  cfesa: true,
  brands: ["Jackson", "Hobart", "Vulcan"],
  coverage: NOT_CONFIRMED,
  hours: {
    state: "as_published",
    text: "M - F 8:00a - 5:00p",
    openNow: "open",
    evidence: JACKSON,
  },
});

const EAST_BAY = card({
  slug: "east-bay-refrigeration",
  name: "East Bay Refrigeration",
  place: "Hayward, CA",
  miles: 9.8,
  phone: "(510) 555-0199",
  brands: ["True", "Traulsen"],
  coverage: {
    state: "covered",
    reason: "Serves Alameda County, CA",
    via: "county",
    evidence: {
      label: "Company says",
      assertedBy: "company_says",
      source: "company_site",
      sourceUrl: null,
      seenAt: "2026-12-17",
    },
  },
});

const LONG_NAME = card({
  slug: "pacific-coast-commercial-kitchen-equipment-service-and-repair",
  name: "Pacific Coast Commercial Kitchen Equipment Service and Repair Specialists of Northern California",
  types: ["Service Companies", "Parts Suppliers", "Dealers & Distributors"],
  place: "San Leandro, CA",
  miles: 12.1,
  phone: null,
  coverage: {
    state: "edge",
    reason: "Area listed reaches the edge of this ZIP's county",
    via: "radius",
    evidence: null,
  },
});

const MORE: CompanyCard[] = [
  "Bay Master Appliance",
  "Golden Gate Food Equipment",
  "Peninsula Kitchen Service",
  "Tri-Valley Restaurant Repair",
  "Diablo Commercial Appliance",
].map((name, i) =>
  card({
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name,
    place: ["Oakland, CA", "San Mateo, CA", "Redwood City, CA", "Pleasanton, CA", "Concord, CA"][i],
    miles: 14 + i * 3.2,
    phone: `(925) 555-01${10 + i}`,
    coverage: NOT_CONFIRMED,
  }),
);

function listings(
  output: FesToolOutput<"nearby">,
  input: Record<string, unknown> = { zip: "94539" },
): MessagePhase {
  return { kind: "fes_listings", fes: { tool: "nearby", input, output } };
}

/** A company as a brand page lists it: who it is and why. */
function brandCompany({ slug, name, place }: CompanyCard, evidence: Evidence[]): BrandCompany {
  return { slug, name, place, evidence };
}

const IGNITE = card({
  slug: "ignite-foodservice-solutions",
  name: "Ignite Foodservice Solutions",
  types: ["Manufacturer Reps"],
  place: "Sacramento, CA",
  phone: "(916) 555-0110",
});

const ORIGIN = { label: "94539 (Fremont, CA)", lng: -121.92, lat: 37.53 };

const HOBART: FesResult = {
  tool: "find_by_brand",
  input: { brand: "Hobart" },
  output: {
    brand: { slug: "hobart", name: "Hobart" },
    notes: [],
    hasMore: false,
    results: [
      { ...IGNITE, evidence: [MAFSI] },
      {
        ...card({
          slug: "bay-master-appliance",
          name: "Bay Master Appliance",
          place: "Oakland, CA",
          phone: "(510) 555-0170",
          brands: ["Hobart"],
        }),
        evidence: [COMPANY_SAYS_HOBART],
      },
    ],
  },
};

const PROFILE: FesToolOutput<"get_company"> = {
  company: {
    slug: "united-service-technologies",
    name: "United Service Technologies",
    types: ["Service Companies"],
    url: "https://fes.directory/united-service-technologies",
    websiteUrl: "https://www.ust-service.com",
    description:
      "Hot-side equipment service for supermarkets: delis, bakeries, meat and seafood counters.",
    place: "Fremont, CA",
    listedBy: ["Jackson"],
    cfesa: true,
  },
  locations: [
    {
      id: "loc-1",
      kind: "headquarters",
      address: "4120 Business Center Dr, Fremont, CA 94538",
      lng: -121.97,
      lat: 37.5,
      phone: "(510) 555-0142",
      hours: {
        state: "as_published",
        text: "M - F 8:00a - 5:00p",
        openNow: "open",
        evidence: JACKSON,
      },
    },
    {
      id: "loc-2",
      kind: "branch",
      address: "1450 N Market Blvd, Sacramento, CA 95834",
      lng: -121.49,
      lat: 38.64,
      phone: "(916) 555-0177",
      hours: { state: "not_confirmed", text: "Hours not confirmed" },
    },
  ],
  contacts: [
    { phone: "(510) 555-0142", email: null, purpose: "main" },
    { phone: null, email: "service@ust-service.com", purpose: "main" },
  ],
  brands: [
    { brand: "Jackson", relation: "listed_by", evidence: JACKSON },
    {
      brand: "Hobart",
      relation: "services",
      evidence: { ...COMPANY_SAYS_HOBART, sourceUrl: "https://www.ust-service.com" },
    },
    {
      brand: "Vulcan",
      relation: "services",
      evidence: { ...COMPANY_SAYS_HOBART, sourceUrl: "https://www.ust-service.com" },
    },
  ],
  memberships: [CFESA],
  serviceAreas: [],
  credentials: [],
  sources: [
    {
      label: "Company website",
      assertedBy: "company_says",
      source: "company_site",
      sourceUrl: "https://www.ust-service.com",
      seenAt: "2026-12-21",
    },
    JACKSON,
    CFESA,
  ],
  family: { parent: null, children: [] },
  notes: [],
};

const EMPTY_PROFILE: FesToolOutput<"get_company"> = {
  company: {
    slug: "sierra-hood-cleaning",
    name: "Sierra Hood Cleaning",
    types: [],
    url: null,
    websiteUrl: null,
    description: null,
    place: null,
    listedBy: [],
    cfesa: false,
  },
  locations: [],
  contacts: [],
  brands: [],
  memberships: [],
  serviceAreas: [],
  credentials: [],
  sources: [],
  family: { parent: null, children: [] },
  notes: [],
};

export type FesFixture = { id: string; label: string; phase: MessagePhase };

export const FES_FIXTURES: FesFixture[] = [
  { id: "listings-streaming", label: "Listings: streaming", phase: { kind: "fes_listings", pending: true } },
  {
    id: "listings-error",
    label: "Listings: error",
    phase: {
      kind: "fes_listings",
      error: "FES Directory took too long to answer. Try again in a moment.",
    },
  },
  {
    id: "listings-empty",
    label: "Listings: empty",
    phase: listings({
      origin: ORIGIN,
      results: [],
      notes: ["No Parts Suppliers within 50 mi of 94539."],
    }),
  },
  { id: "listings-one", label: "Listings: one", phase: listings({ origin: ORIGIN, results: [UST], notes: [] }) },
  {
    id: "listings-many",
    label: "Listings: many, missing hours, unconfirmed coverage",
    phase: listings({
      origin: ORIGIN,
      results: [UST, EAST_BAY, LONG_NAME, ...MORE],
      notes: ["Hours on file for 1 of 8 results; 7 unknown."],
    }),
  },
  {
    id: "listings-long-name",
    label: "Listings: long name, no phone",
    phase: listings({ origin: ORIGIN, results: [LONG_NAME], notes: [] }),
  },
  {
    id: "listings-search",
    label: "Listings: search_companies with notes and more",
    phase: {
      kind: "fes_listings",
      fes: {
        tool: "search_companies",
        input: { query: "walk-in cooler repair", near: { place: "Fresno, CA" } },
        output: {
          results: [EAST_BAY, ...MORE.slice(0, 2)],
          notes: ["Open-now filter skipped: hours on file for 0 of 3 results."],
          hasMore: true,
        },
      },
    },
  },
  { id: "listings-brand", label: "Listings: find_by_brand evidence", phase: { kind: "fes_listings", fes: HOBART } },
  { id: "company-streaming", label: "Company: streaming", phase: { kind: "fes_company", pending: true } },
  {
    id: "company-full",
    label: "Company: profile",
    phase: { kind: "fes_company", fes: { tool: "get_company", input: { slug: UST.slug }, output: PROFILE } },
  },
  {
    id: "company-empty",
    label: "Company: nothing on file",
    phase: {
      kind: "fes_company",
      fes: { tool: "get_company", input: { slug: EMPTY_PROFILE.company.slug }, output: EMPTY_PROFILE },
    },
  },
  {
    id: "company-error",
    label: "Company: error",
    phase: { kind: "fes_company", error: "FES Directory rejected the request: no company with slug acme" },
  },
  { id: "coverage-streaming", label: "Coverage: streaming", phase: { kind: "fes_coverage", pending: true } },
  {
    id: "coverage-unknown",
    label: "Coverage: not confirmed",
    phase: {
      kind: "fes_coverage",
      fes: {
        tool: "check_coverage",
        input: { slug: "east-bay-refrigeration", zip: "94539" },
        output: {
          coverage: NOT_CONFIRMED,
          nearestBranch: { label: "Hayward, CA", miles: 9.8 },
          notes: ["No service area on file. Unknown is not a no."],
        },
      },
    },
  },
  {
    id: "coverage-covered",
    label: "Coverage: covered",
    phase: {
      kind: "fes_coverage",
      fes: {
        tool: "check_coverage",
        input: { slug: "east-bay-refrigeration", zip: "94539" },
        output: {
          company: { slug: "east-bay-refrigeration", name: "East Bay Refrigeration" },
          coverage: EAST_BAY.coverage!,
          nearestBranch: { label: "Hayward, CA", miles: 9.8 },
          notes: [],
        },
      },
    },
  },
  {
    id: "coverage-not-listed",
    label: "Coverage: not listed, no branch",
    phase: {
      kind: "fes_coverage",
      fes: {
        tool: "check_coverage",
        input: { slug: LONG_NAME.slug, place: "Reno, NV" },
        output: {
          company: { slug: LONG_NAME.slug, name: LONG_NAME.name },
          coverage: {
            state: "not_listed",
            reason: "Area listed doesn't include this ZIP",
            via: "county",
            evidence: null,
          },
          nearestBranch: null,
          notes: [],
        },
      },
    },
  },
  {
    id: "coverage-error",
    label: "Coverage: error",
    phase: { kind: "fes_coverage", error: "FES Directory is getting a lot of questions right now. Try again in a minute." },
  },
  { id: "brands-streaming", label: "Brands: streaming", phase: { kind: "fes_brands", pending: true } },
  {
    id: "brands-list",
    label: "Brands: list",
    phase: {
      kind: "fes_brands",
      fes: {
        tool: "list_brands",
        input: { query: "ho" },
        output: {
          brands: [
            { slug: "hobart", name: "Hobart", owner: "ITW Food Equipment Group", counts: { services: 12, listed_by: 0, reps: 5, parts: 2, sells: 0 } },
            { slug: "hoshizaki", name: "Hoshizaki", owner: null, counts: { services: 9, listed_by: 0, reps: 0, parts: 0, sells: 0 } },
            { slug: "hollymatic", name: "Hollymatic Corporation of America Meat Processing Equipment", owner: null, counts: { services: 0, listed_by: 0, reps: 0, parts: 0, sells: 0 } },
          ],
          hasMore: false,
        },
      },
    },
  },
  {
    id: "brands-empty",
    label: "Brands: none matched",
    phase: { kind: "fes_brands", fes: { tool: "list_brands", input: { query: "zzz" }, output: { brands: [], hasMore: false } } },
  },
  {
    id: "brand-page",
    label: "Brands: get_brand",
    phase: {
      kind: "fes_brands",
      fes: {
        tool: "get_brand",
        input: { slug: "jackson", state: "CA" },
        output: {
          brand: { slug: "jackson", name: "Jackson", url: "https://fes.directory/brands/jackson" },
          owner: { slug: "ali-group", name: "Ali Group" },
          aliases: ["Jackson WWS", "Jackson MSC"],
          servicers: {
            listedBy: [brandCompany(UST, [JACKSON])],
            companySays: [brandCompany(EAST_BAY, [COMPANY_SAYS_HOBART])],
          },
          repsByRegion: [{ region: "Northern California", companies: [brandCompany(IGNITE, [MAFSI])] }],
          partsSources: [],
          dealers: [],
          notes: [],
        },
      },
    },
  },
  { id: "compare-streaming", label: "Compare: streaming", phase: { kind: "fes_compare", pending: true } },
  {
    id: "compare-two",
    label: "Compare: two companies",
    phase: {
      kind: "fes_compare",
      fes: {
        tool: "compare_companies",
        input: { slugs: [UST.slug, EAST_BAY.slug], zip: "94539" },
        output: {
          companies: [
            { slug: UST.slug, name: UST.name },
            { slug: EAST_BAY.slug, name: EAST_BAY.name },
          ],
          rows: [
            { field: "types", values: ["Service Companies", "Service Companies"] },
            { field: "distance", values: ["3.4 mi", "9.8 mi"] },
            { field: "coverage", values: ["Coverage not confirmed", "Serves Alameda County, CA"] },
            { field: "phone", values: ["(510) 555-0142", "(510) 555-0199"] },
            { field: "hours", values: ["M - F 8:00a - 5:00p", "Not on file"] },
            { field: "brands in common", values: ["Not on file", "Not on file"] },
            { field: "Listed by", values: ["Jackson", "Not on file"] },
            { field: "memberships", values: ["CFESA member", "Not on file"] },
            { field: "sources", values: ["Company website, Jackson locator", "Company website"] },
          ],
        },
      },
    },
  },
  {
    id: "compare-four",
    label: "Compare: four companies",
    phase: {
      kind: "fes_compare",
      fes: {
        tool: "compare_companies",
        input: { slugs: [UST.slug, EAST_BAY.slug, LONG_NAME.slug, MORE[0].slug] },
        output: {
          companies: [UST, EAST_BAY, LONG_NAME, MORE[0]].map(({ slug, name }) => ({ slug, name })),
          rows: [
            { field: "types", values: ["Service Companies", "Service Companies", "Service Companies, Parts Suppliers", "Service Companies"] },
            { field: "phone", values: ["(510) 555-0142", "(510) 555-0199", "Not on file", "(925) 555-0110"] },
            { field: "hours", values: ["M - F 8:00a - 5:00p", "Not on file", "Not on file", "Not on file"] },
          ],
        },
      },
    },
  },
  {
    id: "compare-error",
    label: "Compare: error",
    phase: { kind: "fes_compare", error: "Couldn't reach FES Directory (fetch failed)." },
  },
];

/** The full profile, for panel stories. */
export const FES_PROFILE_FIXTURE = PROFILE;
export const FES_EMPTY_PROFILE_FIXTURE = EMPTY_PROFILE;
