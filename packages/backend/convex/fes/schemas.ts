import { z } from "zod";

import type { FesPhaseKind } from "./kinds";

export { FES_PHASE_KINDS, isFesPhaseKind, type FesPhaseKind } from "./kinds";

/* The FES Directory tool contract (docs/fes/fes-mcp-contract.json, generated
   by fes-app; real exchanges in docs/fes/mcp-transcripts).
   fes.directory serves these 8 tools at /mcp/fes; this file parses what comes
   back at the boundary. Optional fields get defaults so the rest of the app
   reads one complete shape. Unknown keys are dropped. The web app imports
   these types (type-only) so cards and parsers can't drift. */

export const evidenceSchema = z.object({
  label: z.string(),
  assertedBy: z.enum([
    "issuer",
    "company_says",
    "owner_submitted",
    "admin",
    "third_party",
  ]),
  source: z.string().nullable().default(null),
  sourceUrl: z.string().nullable().default(null),
  seenAt: z.string().nullable().default(null),
});

export const coverageStateSchema = z.enum([
  "covered",
  "edge",
  "not_listed",
  "unknown",
]);

export const coverageSchema = z.object({
  state: coverageStateSchema,
  reason: z.string(),
  via: z.enum(["zip", "county", "radius", "state"]).nullable().default(null),
  evidence: evidenceSchema.nullable().default(null),
});

export const hoursSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("as_published"),
    text: z.string(),
    openNow: z.enum(["open", "closed", "unknown"]).default("unknown"),
    evidence: evidenceSchema,
  }),
  z.object({
    state: z.literal("not_confirmed"),
    text: z.literal("Hours not confirmed").default("Hours not confirmed"),
  }),
]);

export const companyRefSchema = z.object({
  slug: z.string(),
  name: z.string(),
});

export const relationSchema = z.enum([
  "services",
  "listed_by",
  "reps",
  "parts",
  "sells",
]);

/** A company on a brand page: who it is and why it is there. */
export const brandCompanySchema = z.object({
  slug: z.string(),
  name: z.string(),
  place: z.string().nullable().default(null),
  evidence: z.array(evidenceSchema).default([]),
});

export const companyCardSchema = z.object({
  slug: z.string(),
  name: z.string(),
  types: z.array(z.string()).default([]),
  url: z.string().nullable().default(null),
  place: z.string().nullable().default(null),
  miles: z.number().nullable().default(null),
  phone: z.string().nullable().default(null),
  listedBy: z.array(z.string()).default([]),
  cfesa: z.boolean().default(false),
  brands: z.array(z.string()).default([]),
  /** Only present when the search had a place. */
  coverage: coverageSchema.optional(),
  /** Only on brand searches: why this company matched, issuer first. */
  evidence: z.array(evidenceSchema).optional(),
  /** Not in the contract yet: the server sends no hours on cards today, so
   *  cards read "Hours not confirmed" until it does. */
  hours: hoursSchema.optional(),
  /** Not in the contract yet: where the matched location sits, so the
   *  results map can pin it without a profile lookup. Kept when the server
   *  sends it; until then the map reads coordinates from get_company. */
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
});

/* ---- Tool outputs ---------------------------------------------------- */

export const searchCompaniesOutput = z.object({
  results: z.array(companyCardSchema),
  notes: z.array(z.string()).default([]),
  hasMore: z.boolean().default(false),
});

export const nearbyOutput = z.object({
  origin: z.object({ label: z.string(), lng: z.number(), lat: z.number() }),
  results: z.array(companyCardSchema),
  notes: z.array(z.string()).default([]),
});

export const companyLocationSchema = z.object({
  id: z.string(),
  kind: z.string(),
  address: z.string().nullable().default(null),
  lng: z.number().nullable().default(null),
  lat: z.number().nullable().default(null),
  phone: z.string().nullable().default(null),
  hours: hoursSchema,
});

export const companyProfileSchema = z.object({
  slug: z.string(),
  name: z.string(),
  types: z.array(z.string()).default([]),
  url: z.string().nullable().default(null),
  websiteUrl: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  place: z.string().nullable().default(null),
  listedBy: z.array(z.string()).default([]),
  cfesa: z.boolean().default(false),
});

export const getCompanyOutput = z.object({
  company: companyProfileSchema,
  locations: z.array(companyLocationSchema).default([]),
  contacts: z
    .array(
      z.object({
        phone: z.string().nullable().default(null),
        email: z.string().nullable().default(null),
        purpose: z.string().default("main"),
      }),
    )
    .default([]),
  brands: z
    .array(
      z.object({
        brand: z.string(),
        relation: relationSchema,
        evidence: evidenceSchema,
      }),
    )
    .default([]),
  memberships: z.array(evidenceSchema).default([]),
  serviceAreas: z
    .array(
      z.object({
        kind: z.enum(["zip", "county", "radius", "state"]),
        summary: z.string(),
        evidence: evidenceSchema,
      }),
    )
    .default([]),
  /** Empty in the data today; kept loose until the directory has any. */
  credentials: z
    .array(
      z.object({
        name: z.string(),
        evidence: evidenceSchema.nullable().default(null),
      }),
    )
    .default([]),
  sources: z.array(evidenceSchema).default([]),
  family: z
    .object({
      parent: companyRefSchema.nullable().default(null),
      children: z.array(companyRefSchema).default([]),
    })
    .default({ parent: null, children: [] }),
  notes: z.array(z.string()).default([]),
});

export const checkCoverageOutput = z.object({
  /** Not in the contract; the card falls back to the slug. */
  company: companyRefSchema.optional(),
  coverage: coverageSchema,
  nearestBranch: z
    .object({ label: z.string(), miles: z.number() })
    .nullable()
    .default(null),
  notes: z.array(z.string()).default([]),
});

export const findByBrandOutput = z.object({
  brand: companyRefSchema,
  results: z.array(
    companyCardSchema.extend({ evidence: z.array(evidenceSchema).default([]) }),
  ),
  notes: z.array(z.string()).default([]),
  hasMore: z.boolean().default(false),
});

export const listBrandsOutput = z.object({
  brands: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      owner: z.string().nullable().default(null),
      counts: z.record(z.string(), z.number()).default({}),
    }),
  ),
  hasMore: z.boolean().default(false),
});

export const getBrandOutput = z.object({
  brand: companyRefSchema.extend({ url: z.string().nullable().default(null) }),
  owner: companyRefSchema.nullable().default(null),
  aliases: z.array(z.string()).default([]),
  servicers: z
    .object({
      listedBy: z.array(brandCompanySchema).default([]),
      companySays: z.array(brandCompanySchema).default([]),
    })
    .default({ listedBy: [], companySays: [] }),
  repsByRegion: z
    .array(
      z.object({
        region: z.string(),
        companies: z.array(brandCompanySchema).default([]),
      }),
    )
    .default([]),
  partsSources: z.array(brandCompanySchema).default([]),
  dealers: z.array(brandCompanySchema).default([]),
  notes: z.array(z.string()).default([]),
});

export const compareCompaniesOutput = z.object({
  /** Column heads, one per compared company, in column order. */
  companies: z.array(companyRefSchema),
  rows: z.array(
    z.object({
      field: z.string(),
      values: z.array(z.string()),
    }),
  ),
});

/* ---- The tool table -------------------------------------------------- */

/** Each tool, the phase kind its result renders as, and its output parser. */
export const FES_TOOLS = {
  search_companies: { phase: "fes_listings", output: searchCompaniesOutput },
  nearby: { phase: "fes_listings", output: nearbyOutput },
  find_by_brand: { phase: "fes_listings", output: findByBrandOutput },
  get_company: { phase: "fes_company", output: getCompanyOutput },
  check_coverage: { phase: "fes_coverage", output: checkCoverageOutput },
  list_brands: { phase: "fes_brands", output: listBrandsOutput },
  get_brand: { phase: "fes_brands", output: getBrandOutput },
  compare_companies: { phase: "fes_compare", output: compareCompaniesOutput },
} as const satisfies Record<string, { phase: FesPhaseKind; output: z.ZodType }>;

export type FesToolName = keyof typeof FES_TOOLS;

export function isFesToolName(name: string): name is FesToolName {
  return Object.hasOwn(FES_TOOLS, name);
}

export type Evidence = z.infer<typeof evidenceSchema>;
export type Coverage = z.infer<typeof coverageSchema>;
export type CoverageState = z.infer<typeof coverageStateSchema>;
export type Hours = z.infer<typeof hoursSchema>;
export type CompanyCard = z.infer<typeof companyCardSchema>;
export type CompanyRef = z.infer<typeof companyRefSchema>;
export type BrandCompany = z.infer<typeof brandCompanySchema>;
export type CompanyLocation = z.infer<typeof companyLocationSchema>;

export type FesToolOutput<T extends FesToolName> = z.infer<
  (typeof FES_TOOLS)[T]["output"]
>;

/** What a FES phase stores: the tool, what was asked, and the parsed answer. */
export type FesResult = {
  [T in FesToolName]: {
    tool: T;
    input: Record<string, unknown>;
    output: FesToolOutput<T>;
  };
}[FesToolName];

type ToolsFor<K extends FesPhaseKind> = {
  [T in FesToolName]: (typeof FES_TOOLS)[T]["phase"] extends K ? T : never;
}[FesToolName];

/** The results a phase kind can carry. */
export type FesResultFor<K extends FesPhaseKind> = Extract<
  FesResult,
  { tool: ToolsFor<K> }
>;
