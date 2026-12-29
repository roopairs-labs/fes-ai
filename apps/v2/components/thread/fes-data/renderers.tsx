import { FesErrorNotice, FesSkeleton } from "../fes/fes-ui";
import type { PhaseRendererRegistry } from "../phase-renderer";
import { FesDataCard } from "./fes-data-card";

export const FES_DATA_RENDERERS: PhaseRendererRegistry = {
  fes_data: ({ phase, key, animate }) => {
    if (phase.pending) return <FesSkeleton key={key} rows={2} label="Checking FES Data" />;
    if (phase.error) return <FesErrorNotice key={key} message={phase.error} />;
    return phase.sheet ? <FesDataCard key={key} sheet={phase.sheet} animate={animate} /> : null;
  },
};
