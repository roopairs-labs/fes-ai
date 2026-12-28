import type { Doc } from "../_generated/dataModel";

type Phase = NonNullable<Doc<"messages">["phases"]>[number];

/** The finished charts in a reply. A shared chat holds back a `live` one: it
 *  reads its numbers from an app its owner connected. */
export function chartsIn(phases: Phase[] = []) {
  return phases.flatMap((phase, index) =>
    phase.kind === "chart" && phase.chart
      ? [{ index, chart: phase.chart, contentOffset: phase.contentOffset ?? null, live: phase.chart.binding !== undefined }]
      : [],
  );
}
