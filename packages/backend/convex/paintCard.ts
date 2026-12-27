import type { MessagePhase } from "./validators";

/* Which card in a reply a picture belongs to. Apart from imageWorker.ts, which
   loads the clients that paint and bill. */

/** How often checkPaint looks at a paint that is still running. */
export const PAINT_CHECK_MS = 60 * 1000;

/** Whether a card waits for this picture. One that no request has taken yet has
 *  no number. */
export function isWaitingCard(phase: MessagePhase, callIdx?: number): boolean {
  return phase.kind === "image" && phase.pending === true && phase.callIdx === callIdx;
}
