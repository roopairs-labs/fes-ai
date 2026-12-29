import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { hostSessionOf, isOver } from "./sessionState";

/* Which session from a host app started a piece of work that goes on without
   its tab. `work` is the id of a reply's stream, of a reply in a locked chat,
   of a queued message or of an approval. Work of any other session has no mark. */

const startedBy = async (ctx: Pick<QueryCtx, "db">, work: string): Promise<Doc<"hostSessions"> | null> => {
  const mark = await ctx.db
    .query("hostSessionWork")
    .withIndex("by_work", (q) => q.eq("work", work))
    .first();
  return mark && (await ctx.db.get(mark.hostSessionId));
};

/** Marks work the caller starts. Work that comes `from` earlier work belongs to
 *  whoever started that, and not to who happens to set it off. */
export async function markWork(ctx: MutationCtx, work: string, from?: string): Promise<void> {
  const identity = from === undefined ? await ctx.auth.getUserIdentity() : null;
  const session = from === undefined ? identity && (await hostSessionOf(ctx, identity)) : await startedBy(ctx, from);
  if (session) await ctx.db.insert("hostSessionWork", { hostSessionId: session._id, work });
}

/** The session that started this and has ended since, or null. */
export async function endedSessionOf(ctx: Pick<QueryCtx, "db">, work: string): Promise<Doc<"hostSessions"> | null> {
  const session = await startedBy(ctx, work);
  return session && (await isOver(ctx, session, { exact: true })) ? session : null;
}

export { startedBy as hostSessionBehind };
