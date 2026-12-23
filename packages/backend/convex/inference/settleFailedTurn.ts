import type { StreamId } from "@convex-dev/persistent-text-streaming";

import { components, internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { retryTransient } from "./transient";
import { setupErrorMessage } from "./turnErrors";

/* Settle a turn whose handler threw before writing a terminal status. Best
   effort and idempotent: a reply that already says what went wrong is left
   alone (failTurnForStream checks), and if this also fails the watchdog is
   still the backstop. */
export async function settleFailedTurn(
  ctx: Pick<ActionCtx, "runMutation">,
  streamId: string,
  error: unknown,
): Promise<void> {
  try {
    await retryTransient(() =>
      ctx.runMutation(internal.streamWatchdog.failTurnForStream, {
        streamId,
        content: setupErrorMessage(error),
      }),
    );
  } catch (settleError) {
    console.error("assistant_turn_settle_failed", {
      streamId,
      error: settleError instanceof Error ? settleError.message : String(settleError),
    });
  }
  try {
    await ctx.runMutation(components.persistentTextStreaming.lib.setStreamStatus, {
      streamId: streamId as StreamId,
      status: "error",
    });
  } catch {
    // The message row is the source of truth; a stale stream status is harmless.
  }
}
