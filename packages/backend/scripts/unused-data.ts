#!/usr/bin/env bun
/* Counts old stored data, and clears it when asked. convex/unusedData.ts says
   what that is.

     bun scripts/unused-data.ts --deployment <name>

   This counts and changes nothing. Add `--clear locked` to clear what it finds
   in locked chats, or `--clear all` to clear the reply streams no reply names
   as well. It asks before it clears anything.

   Every other flag goes to `convex run`. Give the deployment's full name, like
   word-word-123: a checkout linked to a local deployment ignores --prod, and
   `--deployment prod` too. The count uses read-only inline queries, so it works
   before unusedData.ts is deployed. It fetches ids, never text. */

import { join } from "node:path";

import { LOCKED_REPLY_FAILED, LOCKED_THREAD_TITLE } from "../convex/lockedThreads";

const flags = process.argv.slice(2);
const at = flags.indexOf("--clear");
const clear = at === -1 ? null : flags.splice(at, 2)[1];
if (clear !== null && clear !== "locked" && clear !== "all") {
  console.error("Use --clear locked or --clear all.");
  process.exit(2);
}

/** Most ids one call is given. It says how many it got to. */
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
 *  return for one row, or null to leave it out. */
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
        return { picked: picked.filter((one) => one !== null), isDone, continueCursor };
      } })`,
      ...args,
    );
    found.push(...page.picked);
    if (page.isDone) return found;
    cursor = page.continueCursor;
  }
}

const deployment = await convexRun<string>(
  "--inline-query",
  "export default query({ handler: async () => process.env.CONVEX_CLOUD_URL })",
);

// Streams first: one made after this is not in the list, so it can't be
// mistaken for an old one.
const all = await readAll<string>('query("streams")', "row._id", "--component", "persistentTextStreaming");
const named = await readAll<{ streamId: string; lockedChat: string | null }>(
  'query("messages").withIndex("by_stream_id", (q) => q.gt("streamId", ""))',
  "{ streamId: row.streamId, lockedChat: (await ctx.db.get(row.threadId))?.lock ? row.threadId : null }",
);
const lockedChats = await readAll<{ id: string; name: boolean; summary: boolean }>(
  'query("threads")',
  `!row.lock ? null : {
    id: row._id,
    name: row.title !== ${JSON.stringify(LOCKED_THREAD_TITLE)},
    summary: row.compactionSummary !== undefined ||
      (await ctx.db.query("threadCompaction").withIndex("by_thread", (q) => q.eq("threadId", row._id)).first()) !== null,
  }`,
);
const failedReplies = await readAll<string>(
  'query("messages").withIndex("by_status", (q) => q.eq("status", "error"))',
  `row.sealed || ["", ${JSON.stringify(LOCKED_REPLY_FAILED)}].includes(row.content) ||
    !(await ctx.db.get(row.threadId))?.lock ? null : row._id`,
);

const chatOf = new Map(named.map(({ streamId, lockedChat }) => [streamId, lockedChat]));
const inLockedChats = all.filter((id) => chatOf.get(id));
const unnamed = all.filter((id) => !chatOf.has(id));

console.log(`Deployment: ${deployment}`);
console.log(`${all.length} reply streams in the store:`);
console.log(`  ${all.length - inLockedChats.length - unnamed.length} belong to replies in chats that aren't locked. They stay.`);
console.log(`  ${inLockedChats.length} belong to replies in locked chats.`);
console.log(`  ${unnamed.length} aren't named by any reply.`);
console.log(`${lockedChats.length} locked chats:`);
console.log(`  ${lockedChats.filter((chat) => chat.name).length} with a stored name to reset.`);
console.log(`  ${lockedChats.filter((chat) => chat.summary).length} with a stored summary to clear.`);
console.log(`${failedReplies.length} failed replies in locked chats to reset to "${LOCKED_REPLY_FAILED}"`);

if (clear) {
  if (prompt(`This can't be undone. Type yes to clear it from ${deployment}:`) !== "yes") {
    console.log("Nothing was cleared.");
    process.exit(1);
  }

  let deleted = 0;
  let kept = 0;
  let old = clear === "all" ? [...inLockedChats, ...unnamed] : inLockedChats;
  while (old.length > 0) {
    const result = await convexRun<{ done: number; deleted: number; kept: number }>(
      "unusedData:clearStreams",
      JSON.stringify({ streamIds: old.slice(0, BATCH) }),
    );
    old = old.slice(result.done);
    deleted += result.deleted;
    kept += result.kept;
  }
  console.log(`Deleted ${deleted} reply streams. Kept ${kept} that are in use or still being written.`);

  let reset = 0;
  let chats = lockedChats.filter((chat) => chat.name || chat.summary).map((chat) => chat.id);
  while (chats.length > 0) {
    const result = await convexRun<{ done: number; reset: number }>(
      "unusedData:resetLockedChats",
      JSON.stringify({ threadIds: chats.slice(0, BATCH) }),
    );
    chats = chats.slice(result.done);
    reset += result.reset;
  }
  console.log(`Reset the name and summary of ${reset} locked chats.`);

  let resetReplies = 0;
  let replies = failedReplies;
  while (replies.length > 0) {
    const result = await convexRun<{ done: number; reset: number }>(
      "unusedData:resetFailedReplies",
      JSON.stringify({ messageIds: replies.slice(0, BATCH) }),
    );
    replies = replies.slice(result.done);
    resetReplies += result.reset;
  }
  console.log(`Reset ${resetReplies} failed replies.`);
}
