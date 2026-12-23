import type { FesPhaseKind } from "@whirl/backend/convex/fes/kinds";

/* Activity-line copy for FES Directory phases (lib/phase-activity.ts). */

const ACTION: Record<FesPhaseKind, string> = {
  fes_listings: "Searching FES Directory",
  fes_company: "Opening the profile",
  fes_coverage: "Checking coverage",
  fes_brands: "Looking up brands",
  fes_compare: "Comparing companies",
};

const DONE: Record<FesPhaseKind, string> = {
  fes_listings: "Searched FES Directory",
  fes_company: "Opened a profile",
  fes_coverage: "Checked coverage",
  fes_brands: "Looked up brands",
  fes_compare: "Compared companies",
};

export function fesPhaseAction(kind: FesPhaseKind): string {
  return ACTION[kind];
}

export function fesCompletedLabel(kind: FesPhaseKind, failed: boolean): string {
  return failed ? "Couldn't reach FES Directory" : DONE[kind];
}
