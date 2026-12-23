import { FES_PHASE_KINDS } from "@whirl/backend/convex/fes/kinds";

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
] as const;

export type MessagePhaseKind = (typeof MESSAGE_PHASE_KINDS)[number];
