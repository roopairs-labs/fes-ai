import { v } from "convex/values";

import { internalMutation } from "../_generated/server";
import { attemptStreamId, isCurrentAttempt, isOpenAttempt } from "../inference/replyAttempt";
import { FES_PHASE_KINDS } from "./kinds";

/* Fill the pending FES phase the stream opened on tool-input-start for this
   exact tool call with the parsed result (or a readable error). Parallel
   calls of one kind finish in any order, so the match is by toolCallId, never
   by recency. Append when a provider delivered the whole call at once and
   never opened one. */
export const finalize = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    toolCallId: v.string(),
    kind: v.union(...FES_PHASE_KINDS.map((kind) => v.literal(kind))),
    fes: v.optional(v.any()),
    error: v.optional(v.string()),
    /** Used only when no pending phase exists to inherit a position from. */
    contentOffset: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { assistantId, streamId, toolCallId, kind, fes, error, contentOffset },
  ) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) throw new Error("Assistant message not found");
    if (!isOpenAttempt(assistant, streamId)) return;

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

/* A repeated lookup reuses the first call's cards, and an unusable one has
   none; take away the pending card its own tool-input-start opened. When the
   whole call arrives at once that card can still be on its way, so keep its
   key: addAssistantPhase skips a key it has seen. */
export const drop = internalMutation({
  args: { assistantId: v.id("messages"), streamId: attemptStreamId, toolCallId: v.string() },
  handler: async (ctx, { assistantId, streamId, toolCallId }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) throw new Error("Assistant message not found");
    if (!isCurrentAttempt(assistant, streamId)) return;
    const key = `tool:${toolCallId}`;
    const keys = assistant.phaseKeys ?? [];
    await ctx.db.patch(assistantId, {
      phases: (assistant.phases ?? []).filter(
        (phase) =>
          !(phase.pending && "toolCallId" in phase && phase.toolCallId === toolCallId),
      ),
      phaseKeys: keys.includes(key) ? keys : [...keys, key],
      updatedAt: Date.now(),
    });
  },
});
