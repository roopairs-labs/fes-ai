import { v } from "convex/values";

import { internalMutation } from "../_generated/server";
import { attemptStreamId, isOpenAttempt } from "../inference/replyAttempt";
import { FES_DATA_PHASE_KIND } from "./names";

/* Fills the pending card this exact tool call opened, or appends one when the
   whole call arrived at once. */
export const finalize = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    toolCallId: v.string(),
    sheet: v.optional(v.any()),
    error: v.optional(v.string()),
    contentOffset: v.number(),
  },
  handler: async (ctx, { assistantId, streamId, toolCallId, sheet, error, contentOffset }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) throw new Error("Assistant message not found");
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const payload = {
      kind: FES_DATA_PHASE_KIND,
      ...(sheet !== undefined ? { sheet } : {}),
      ...(error !== undefined ? { error } : {}),
    };
    const index = phases.findIndex(
      (phase) => phase.kind === FES_DATA_PHASE_KIND && phase.pending && phase.toolCallId === toolCallId,
    );
    if (index >= 0) {
      const opened = phases[index]!.contentOffset;
      phases[index] = { ...payload, contentOffset: opened ?? contentOffset };
    } else {
      phases.push({ ...payload, contentOffset });
    }
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});
