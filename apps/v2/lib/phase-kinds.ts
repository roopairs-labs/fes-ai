import { FES_PHASE_KINDS } from "@whirl/backend/convex/fes/kinds";
import { FES_DATA_PHASE_KIND } from "@whirl/backend/convex/fesData/names";

/* Every phase kind the backend can store (convex/validators.ts
   phaseValidator). The client keeps its own list because it renders from a
   hand-kept MessagePhase shape; packages/backend/tests/phaseKinds.test.ts
   fails when the two lists drift, since a missing kind renders nothing and
   never errors. */
export const MESSAGE_PHASE_KINDS = [
  "thought",
  "search",
  "fetch",
  "calc",
  "weather",
  "mcp",
  "skill",
  "history",
  "integrationSuggestion",
  "document",
  "html",
  "chart",
  "image",
  "question",
  "ui",
  "approval",
  ...FES_PHASE_KINDS,
  FES_DATA_PHASE_KIND,
] as const;

/** `leftOut` is never stored: a shared chat puts it where a card isn't shown. */
export type MessagePhaseKind = (typeof MESSAGE_PHASE_KINDS)[number] | "leftOut";
