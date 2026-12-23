import type { Coverage } from "@whirl/backend/convex/fes/schemas";

import { COVERAGE_COPY } from "./fes-format";
import { FesPill } from "./fes-ui";

/* One coverage answer as a pill. Covered reads green, edge warm, and
   not-listed / unknown stay quiet: missing data is not an alarm. */
export function CoveragePill({ coverage }: { coverage: Coverage }) {
  const tone =
    coverage.state === "covered"
      ? "green"
      : coverage.state === "edge"
        ? "warm"
        : "muted";
  const text =
    coverage.state === "unknown" ? COVERAGE_COPY.unknown : coverage.reason;
  return (
    <FesPill tone={tone} title={coverage.reason}>
      {text}
    </FesPill>
  );
}
