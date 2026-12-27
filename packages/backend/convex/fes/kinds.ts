/* The phase kinds FES results render as. Kept free of zod so the phase
   validator (validators.ts) and the web app can import it cheaply. */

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
