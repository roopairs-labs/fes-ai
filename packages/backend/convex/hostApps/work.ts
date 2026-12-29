import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { hostSessionOf, isOver } from "./sessionState";

/* Which sessions from a host app a piece of work belongs to when it goes on
   without its tab. `work` is the id of a reply's stream, of a reply in a locked
   chat, of a queued message or of an approval. An approval can have two: the
   one whose reply asked, and the one that answered. Work of any other session
   has no mark. */

/** At most this many are kept for one piece of work, the first ones first. */
const SESSIONS_PER_WORK = 20;

/** Every session this work belongs to. */
export async function hostSessionsBehind(ctx: Pick<QueryCtx, "db">, work: string): Promise<Doc<"hostSessions">[]> {
  const marks = await ctx.db
    .query("hostSessionWork")
    .withIndex("by_work", (q) => q.eq("work", work))
    .take(SESSIONS_PER_WORK);
  const sessions = await Promise.all(marks.map(({ hostSessionId }) => ctx.db.get(hostSessionId)));
  return sessions.filter((session) => session !== null);
}

/** Marks work the caller starts, or adds their answer to. Work that comes
 *  `from` earlier work belongs to the same sessions as that, and not to whoever
 *  happens to set it off. */
export async function markWork(ctx: MutationCtx, work: string, from?: string): Promise<void> {
  const known = new Set((await hostSessionsBehind(ctx, work)).map(({ _id }) => _id));
  for (const { _id } of from === undefined ? await callersSession(ctx) : await hostSessionsBehind(ctx, from)) {
    if (!known.has(_id)) await ctx.db.insert("hostSessionWork", { hostSessionId: _id, work });
  }
}

async function callersSession(ctx: MutationCtx): Promise<Doc<"hostSessions">[]> {
  const identity = await ctx.auth.getUserIdentity();
  const session = identity && (await hostSessionOf(ctx, identity));
  return session ? [session] : [];
}

/** A session this work belongs to that has ended, or null. One is enough to
 *  stop the work. */
export async function endedSessionOf(ctx: Pick<QueryCtx, "db">, work: string): Promise<Doc<"hostSessions"> | null> {
  for (const session of await hostSessionsBehind(ctx, work)) if (await isOver(ctx, session)) return session;
  return null;
}
