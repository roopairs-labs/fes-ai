#!/usr/bin/env bun
/* Counts the reply streams nothing reads any more, and deletes them when
   asked. convex/streamCleanup.ts says which those are.

     bun scripts/old-streams.ts                  count, change nothing
     bun scripts/old-streams.ts --clear locked   delete the ones in locked chats
     bun scripts/old-streams.ts --clear all      delete those, and the ones no
                                                 reply names

   Anything else, such as --prod, goes to `convex run`. The count uses its
   read-only inline queries, so it works before streamCleanup.ts is deployed.
   It fetches ids, never text. */

import { join } from "node:path";

const flags = process.argv.slice(2);
const at = flags.indexOf("--clear");
const clear = at === -1 ? null : flags.splice(at, 2)[1];
if (clear !== null && clear !== "locked" && clear !== "all") {
  console.error("Use --clear locked or --clear all.");
  process.exit(2);
}

/** Streams one call deletes. */
const BATCH = 200;

async function convexRun<T>(...args: string[]): Promise<T> {
  const run = Bun.spawn(["bunx", "convex", "run", ...flags, ...args], {
    cwd: join(import.meta.dir, ".."),
    stderr: "inherit",
  });
  const answer = await new Response(run.stdout).text();
  if ((await run.exited) !== 0) process.exit(1);
  return JSON.parse(answer);
}

/** Runs a query over a whole table. `rows` is the query, `pick` what to
 *  return for one row. */
async function readAll<T>(rows: string, pick: string, ...args: string[]): Promise<T[]> {
  const found: T[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: { picked: T[]; isDone: boolean; continueCursor: string } = await convexRun(
      "--inline-query",
      `export default query({ handler: async (ctx) => {
        const { page, isDone, continueCursor } = await ctx.db.${rows}
          .paginate({ cursor: ${JSON.stringify(cursor)}, numItems: 500, maximumBytesRead: 4194304 });
        const picked = [];
        for (const row of page) picked.push(${pick});
        return { picked, isDone, continueCursor };
      } })`,
      ...args,
    );
    found.push(...page.picked);
    if (page.isDone) return found;
    cursor = page.continueCursor;
  }
}

// Streams first: one made after this is not in the list, so it can't be
// mistaken for an old one.
const all = await readAll<string>('query("streams")', "row._id", "--component", "persistentTextStreaming");
const named = await readAll<{ streamId: string; lockedChat: string | null }>(
  'query("messages").withIndex("by_stream_id", (q) => q.gt("streamId", ""))',
  "{ streamId: row.streamId, lockedChat: (await ctx.db.get(row.threadId))?.lock ? row.threadId : null }",
);

const chatOf = new Map(named.map(({ streamId, lockedChat }) => [streamId, lockedChat]));
const inLockedChats = all.filter((id) => chatOf.get(id));
const unnamed = all.filter((id) => !chatOf.has(id));
const lockedChats = new Set(inLockedChats.map((id) => chatOf.get(id)));

console.log(`${all.length} reply streams in the store:`);
console.log(`  ${all.length - inLockedChats.length - unnamed.length} belong to replies in chats that aren't locked. They stay.`);
console.log(`  ${inLockedChats.length} belong to replies in locked chats (${lockedChats.size} chats).`);
console.log(`  ${unnamed.length} aren't named by any reply.`);

if (clear) {
  const old = clear === "all" ? [...inLockedChats, ...unnamed] : inLockedChats;
  let deleted = 0;
  let kept = 0;
  for (let from = 0; from < old.length; from += BATCH) {
    const streamIds = old.slice(from, from + BATCH);
    const result = await convexRun<{ deleted: number; kept: number }>("streamCleanup:clear", JSON.stringify({ streamIds }));
    deleted += result.deleted;
    kept += result.kept;
  }
  console.log(`Deleted ${deleted}. Kept ${kept} that are in use or still being written.`);
}
