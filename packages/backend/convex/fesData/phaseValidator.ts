import { v } from "convex/values";

import { FES_DATA_PHASE_KIND } from "./names";

/* A FES Data card on a reply. `sheet` is built by our own code from an answer
   already held to the contract (sheet/types.ts), so it is stored as-is and old
   rows keep validating when the card grows. */

export const fesDataPhaseValidator = v.object({
  kind: v.literal(FES_DATA_PHASE_KIND),
  sheet: v.optional(v.any()),
  error: v.optional(v.string()),
  contentOffset: v.optional(v.number()),
  pending: v.optional(v.boolean()),
  toolCallId: v.optional(v.string()),
});
