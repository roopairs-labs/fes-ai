import { v } from "convex/values";

import { internalMutation } from "../_generated/server";
import { FES_PHASE_KINDS } from "./kinds";

/* Fill the pending FES phase the stream opened on tool-input-start for this
   exact tool call with the parsed result (or a readable error). Parallel
   calls of one kind finish in any order, so the match is by toolCallId, never
   by recency. Append when a provider delivered the whole call at once and
   never opened one. */
export const finalize = internalMutation({
  args: {
    assistantId: v.id("messages"),
    toolCallId: v.string(),
    kind: v.union(...FES_PHASE_KINDS.map((kind) => v.literal(kind))),
    fes: v.optional(v.any()),
    error: v.optional(v.string()),
    /** Used only when no pending phase exists to inherit a position from. */
    contentOffset: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { assistantId, toolCallId, kind, fes, error, contentOffset },
  ) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) throw new Error("Assistant message not found");

    const phases = [...(assistant.phases ?? [])];
    const payload = {
      kind,
      ...(fes !== undefined ? { fes } : {}),
      ...(error !== undefined ? { error } : {}),
    };
    const index = phases.findIndex(
      (phase) =>
        phase.kind === kind &&
        phase.pending &&
        "toolCallId" in phase &&
        phase.toolCallId === toolCallId,
    );
    if (index >= 0) {
      const opened = phases[index].contentOffset;
      phases[index] = {
        ...payload,
        ...(opened !== undefined ? { contentOffset: opened } : {}),
      };
      await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
      return;
    }
    phases.push({
      ...payload,
      ...(contentOffset !== undefined ? { contentOffset } : {}),
    });
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});
