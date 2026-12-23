import type { ReactNode } from "react";

import type { MessagePhase } from "@/lib/messages";
import type { MessagePhaseKind } from "@/lib/phase-kinds";

/* What every rich phase card gets. phase-cards.tsx looks the phase kind up
   in a registry of these instead of switching on it. */
export type PhaseRenderContext = {
  phase: MessagePhase;
  key: string | number;
  animate: boolean;
  /** Thread position of this phase (see PhaseCards' `order`). */
  order: number;
  messageTerminal: boolean;
  messageId?: string;
  /** Index of this phase within its message, when known. */
  phaseIndex?: number;
};

export type PhaseRenderer = (context: PhaseRenderContext) => ReactNode;

export type PhaseRendererRegistry = Partial<Record<MessagePhaseKind, PhaseRenderer>>;
