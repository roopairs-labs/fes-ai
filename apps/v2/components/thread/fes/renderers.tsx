import type { ComponentType } from "react";
import type { FesPhaseKind } from "@whirl/backend/convex/fes/kinds";
import type { LocatorResult } from "@whirl/backend/convex/fes/locatorTypes";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import type { PhaseRenderer } from "../phase-renderer";
import { renderStoreSearchPhase } from "../store-search-card";
import { BrandResults } from "./brand-results";
import { CompanySummaryCard } from "./company-summary-card";
import { CompareTable } from "./compare-table";
import { CoverageCheck } from "./coverage-check";
import { FesErrorNotice, FesSkeleton } from "./fes-ui";
import { ListingResults } from "./listing-results";
import { LocatorResults } from "./locator-results";

type FesCard<K extends FesPhaseKind> = ComponentType<{
  result: FesResultFor<K>;
  animate: boolean;
  /** Stable per saved phase: names this result's map in the side panel. */
  mapId: string;
  savedPhase?: string;
  /** The reply is still streaming, so the result just arrived. */
  live: boolean;
}>;

function savedPhaseId(messageId?: string, phaseIndex?: number) {
  return messageId && phaseIndex !== undefined ? JSON.stringify([messageId, phaseIndex]) : undefined;
}

/* One renderer per FES phase kind. Streaming shows a skeleton, a failed call
   shows its readable error, and a result goes to the kind's card. The
   backend writes `fes` from the same tool table that picks the kind
   (convex/fes/schemas.ts FES_TOOLS), so the cast below is that pairing. */
function fesRenderer<K extends FesPhaseKind>(
  _kind: K,
  Card: FesCard<NoInfer<K>>,
  skeleton: { rows: number; label: string },
): PhaseRenderer {
  return function renderFesPhase({ phase, key, animate, order, messageId, phaseIndex, messageTerminal }) {
    if (phase.pending) return <FesSkeleton key={key} rows={skeleton.rows} label={skeleton.label} />;
    if (phase.error) return <FesErrorNotice key={key} message={phase.error} />;
    if (!phase.fes) return null;
    return (
      <Card
        key={key}
        result={phase.fes as FesResultFor<K>}
        animate={animate}
        mapId={`fes:${messageId ?? "thread"}:${phaseIndex ?? order}`}
        savedPhase={savedPhaseId(messageId, phaseIndex)}
        live={!messageTerminal}
      />
    );
  };
}

/* manufacturer_locator results carry their own payload (fes/locatorTypes.ts),
   not a FES Directory tool result. */
const renderLocatorPhase: PhaseRenderer = ({ phase, key, animate, order, messageId, phaseIndex, messageTerminal }) => {
  if (phase.pending) return <FesSkeleton key={key} rows={2} label="Checking manufacturer locators" />;
  if (phase.error) return <FesErrorNotice key={key} message={phase.error} />;
  if (!phase.fes) return null;
  return (
    <LocatorResults
      key={key}
      result={phase.fes as LocatorResult}
      animate={animate}
      mapId={`fes:${messageId ?? "thread"}:${phaseIndex ?? order}`}
      savedPhase={savedPhaseId(messageId, phaseIndex)}
      live={!messageTerminal}
    />
  );
};

export const FES_RENDERERS = {
  fes_listings: fesRenderer("fes_listings", ListingResults, { rows: 3, label: "Searching FES Directory" }),
  fes_company: fesRenderer("fes_company", CompanySummaryCard, { rows: 1, label: "Opening the profile" }),
  fes_coverage: fesRenderer("fes_coverage", CoverageCheck, { rows: 1, label: "Checking coverage" }),
  fes_brands: fesRenderer("fes_brands", BrandResults, { rows: 2, label: "Looking up brands" }),
  fes_compare: fesRenderer("fes_compare", CompareTable, { rows: 2, label: "Comparing companies" }),
  fes_locator: renderLocatorPhase,
  fes_products: renderStoreSearchPhase,
} satisfies Record<FesPhaseKind, PhaseRenderer>;
