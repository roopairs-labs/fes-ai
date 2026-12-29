import { v } from "convex/values";

import { internalMutation } from "../_generated/server";
import { usageWindow, type UsageWindow } from "./tables";

/* What is used of a plan's limits, kept with the connection it was asked on.
   Nothing is ever asked of a provider for this (request.ts). */

/** A provider counts a reset from when it answers, so it can move a little. */
const SAME_RESET_MS = 60_000;

/** Whether saving `next` would change anything that shows. */
export const usageChanged = (saved: UsageWindow[] | undefined, next: UsageWindow[]): boolean =>
  saved?.length !== next.length ||
  next.some((window, index) => {
    const last = saved[index]!;
    return (
      window.usedPercent !== last.usedPercent ||
      window.windowMinutes !== last.windowMinutes ||
      Math.abs(window.resetsAt - last.resetsAt) > SAME_RESET_MS
    );
  });

export const save = internalMutation({
  args: { id: v.id("aiPlanConnections"), windows: v.array(usageWindow) },
  handler: async (ctx, { id, windows }): Promise<null> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind === "connected" && usageChanged(row.usage, windows)) {
      await ctx.db.patch(id, { usage: windows });
    }
    return null;
  },
});
