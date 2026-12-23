import { v } from "convex/values";

import { internalMutation } from "../_generated/server";
import { FES_PHASE_KINDS } from "./kinds";

/* Fill the pending FES phase the stream opened on tool-input-start with the
   parsed result (or a readable error). Mirrors finalizeLastPendingChart:
   prefer the newest pending phase of this kind, and append when a provider
   delivered the whole call at once and never opened one. */
export const finalize = internalMutation({
  args: {
    assistantId: v.id("messages"),
    kind: v.union(...FES_PHASE_KINDS.map((kind) => v.literal(kind))),
    fes: v.optional(v.any()),
    error: v.optional(v.string()),
    /** Used only when no pending phase exists to inherit a position from. */
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, kind, fes, error, contentOffset }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) throw new Error("Assistant message not found");

    const phases = [...(assistant.phases ?? [])];
    const payload = {
      kind,
      ...(fes !== undefined ? { fes } : {}),
      ...(error !== undefined ? { error } : {}),
    };
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === kind && phase.pending) {
        phases[i] = {
          ...payload,
          ...(phase.contentOffset !== undefined
            ? { contentOffset: phase.contentOffset }
            : {}),
        };
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
    phases.push({
      ...payload,
      ...(contentOffset !== undefined ? { contentOffset } : {}),
    });
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});
