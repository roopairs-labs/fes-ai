import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/* Every "may this person use this chat?" question goes through
   convex/sharing/threadAccess.ts (docs/fes/workspaces-sharing-onboarding.md,
   section 4). A new hand-written comparison of thread.userId fails here.
   The sites below predate the access function. Owner-only-by-design sites
   (memory, history search, locked chats, purgeIncognito) stay; the rest move
   to decideThreadAccess in slice 2, and each move lowers its count. */
const KNOWN: Readonly<Record<string, number>> = {
  "sharing/threadAccess.ts": 1, // the one place the owner rule lives
  "threads.ts": 1, // purgeIncognito: incognito chats are never shared
  "lockedThreads.ts": 2, // locked chats are owner only forever
  "userMemory.ts": 1, // personal memory reads only the owner's chats
  "memoryIndex.ts": 1, // same
  "historySearch.ts": 1, // same
  "compaction.ts": 3, // slice 2
  "agents.ts": 2, // slice 2
  "agentApprovals.ts": 2, // slice 2: approval re-check at consume time
  "serviceRequests/requests.ts": 1, // service requests module link, its own permission
};

const CONVEX = join(import.meta.dir, "..", "convex");
const PATTERN = /\bthread\??\.userId\s*[!=]==/g;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "_generated" || name === "node_modules") continue;
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

test("no new hand-written thread owner checks", () => {
  const found: Record<string, number> = {};
  for (const file of files(CONVEX)) {
    const count = (readFileSync(file, "utf8").match(PATTERN) ?? []).length;
    if (count > 0) found[relative(CONVEX, file).replace(/\\/g, "/")] = count;
  }
  // Fewer is fine (a site moved to decideThreadAccess); lower KNOWN with it.
  for (const [file, count] of Object.entries(found)) {
    expect({ file, count: Math.min(count, KNOWN[file] ?? 0) }).toEqual({ file, count });
  }
});
