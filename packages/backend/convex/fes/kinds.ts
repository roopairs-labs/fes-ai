/* The phase kinds FES results render as, and the directory tools' names. Kept
   free of zod so the phase validator (validators.ts), the agent rules
   (agentKit/policy.ts) and the web app can import it cheaply. */

export const FES_PHASE_KINDS = [
  "fes_listings",
  "fes_company",
  "fes_coverage",
  "fes_brands",
  "fes_compare",
  "fes_locator",
  "fes_products",
] as const;

export type FesPhaseKind = (typeof FES_PHASE_KINDS)[number];

export function isFesPhaseKind(kind: string): kind is FesPhaseKind {
  return (FES_PHASE_KINDS as readonly string[]).includes(kind);
}

const FES_TOOL_NAMES = [
  "search_companies",
  "nearby",
  "find_by_brand",
  "get_company",
  "check_coverage",
  "list_brands",
  "get_brand",
  "compare_companies",
] as const;

export type FesToolName = (typeof FES_TOOL_NAMES)[number];

export function isFesToolName(name: string): name is FesToolName {
  return (FES_TOOL_NAMES as readonly string[]).includes(name);
}
