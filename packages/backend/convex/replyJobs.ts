import { StreamIdValidator } from "@convex-dev/persistent-text-streaming";
import { v } from "convex/values";

import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import {
  finalizeAssistantTurn as finalizeAssistantTurnHandler,
  finalizeAssistantTurnArgs,
} from "./inference/finalize";
import { settleFailedTurn } from "./inference/settleFailedTurn";
import { runAssistantTurn as runAssistantTurnHandler } from "./inference/stream";
import { regenerateThreadTitleFromThread } from "./inference/titleRegen";
import { generateThreadTitleForPrompt } from "./inference/titles";
import { accessGateFor, createAccessGate } from "./membership/accessGate";

/* The jobs that ask a model something: a reply, its bookkeeping, a chat's name.
   They load the whole AI toolkit, and Convex runs a file's imports again on
   every call to any function in it. The reads and writes these jobs make dozens
   of times per reply are in inference.ts, so keep the toolkit out of there
   (tests/lightFiles.test.ts checks). */

// The server-driven turn: scheduled with runAfter(0) by sendUserMessage and
// the retry/edit mutations (messages.ts), so generation survives whatever
// happens to the tab that asked for it. The heartbeat + watchdog pair
// (streamWatchdog.ts) still backstops this action dying mid-flight.
export const runAssistantTurn = internalAction({
  args: {
    streamId: StreamIdValidator,
    userId: v.string(),
    userName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    try {
      await runAssistantTurnHandler(ctx, args);
    } catch (error) {
      // Whatever the handler didn't settle itself (a failure before its own
      // error path) becomes a readable, retryable reply right away.
      await settleFailedTurn(ctx, args.streamId, error);
      throw error;
    }
  },
});

// Deferred per-turn bookkeeping (analytics, billing, memory, compaction),
// scheduled by the stream writer the moment the reply settles so the HTTP
// action can return without waiting on these external round trips. See
// inference/finalize.ts for why each step is safe to run off the critical path.
export const finalizeAssistantTurn = internalAction({
  args: finalizeAssistantTurnArgs,
  handler: finalizeAssistantTurnHandler,
});

export const generateThreadTitle = internalAction({
  args: {
    threadId: v.id("threads"),
    prompt: v.string(),
  },
  handler: async (ctx, { threadId, prompt }) => {
    const userId = await ctx.runQuery(internal.inference.threadOwner, { threadId });
    // No model call for someone whose access ended since the send; the
    // title request re-reads access again right before it leaves.
    const access = createAccessGate(() =>
      ctx.runQuery(internal.membership.turnAccess.threadOwnerStillAllowed, { threadId }),
    );
    if (!userId || !(await access.allowed())) {
      await ctx.runMutation(internal.inference.finishTitleRegeneration, { threadId });
      return;
    }
    await generateThreadTitleForPrompt({ ctx, threadId, userId, prompt, access });
  },
});

// Scheduled by threads.regenerateTitle — the user asking for a better name once
// the thread has some conversation in it. `userId` rides along because
// scheduled actions run without an auth identity.
export const regenerateThreadTitle = internalAction({
  args: {
    threadId: v.id("threads"),
    userId: v.string(),
  },
  handler: async (ctx, { threadId, userId }) => {
    const access = accessGateFor(ctx, userId);
    if (!(await access.allowed())) {
      await ctx.runMutation(internal.inference.finishTitleRegeneration, { threadId });
      return;
    }
    await regenerateThreadTitleFromThread({ ctx, threadId, userId, access });
  },
});
