import { type ObjectType, v } from "convex/values";

import type { MessagePhase } from "./validators";

/* Which card in a reply a picture belongs to. Apart from imageWorker.ts, which
   loads the clients that paint and bill. */

/** How often checkPaint looks at a paint that is still running. */
export const PAINT_CHECK_MS = 60 * 1000;

/** What a paint finds its card by: its number, or its prompt if it was queued
 *  before cards had numbers. A call that failed before its paint has neither. */
export const cardKeyArgs = {
  callIdx: v.optional(v.number()),
  prompt: v.optional(v.string()),
};
export type CardKey = ObjectType<typeof cardKeyArgs>;

export function isWaitingCard(phase: MessagePhase, { callIdx, prompt }: CardKey): boolean {
  if (phase.kind !== "image" || !phase.pending || phase.callIdx !== callIdx) return false;
  return callIdx !== undefined || phase.prompt === prompt;
}
