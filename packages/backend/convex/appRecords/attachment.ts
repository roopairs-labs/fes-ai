import { v } from "convex/values";

import { query, requireUserId } from "../membership/guard";
import { closedToOwner } from "../sharing/chatCompany";
import { canUseThread, isBeingDeleted } from "../sharing/threadAccess";

export const forOwner = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    const userId = await requireUserId(ctx);
    const thread = await ctx.db.get(threadId);
    if (!thread || isBeingDeleted(thread) || !(await canUseThread(ctx, thread, userId, "manage"))) return null;
    if (await closedToOwner(ctx, thread, userId)) return null;
    const record = thread.appRecord;
    if (thread.lock) return record?.kind === "sealed" ? { kind: record.kind, value: record.value } : null;
    return record?.kind === "record" ? record : null;
  },
});
