import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/* Every "may this person use this chat?" question goes through
   convex/sharing/threadAccess.ts (docs/fes/workspaces-sharing-onboarding.md,
   section 4). This test keeps an explicit list of every place that still
   decides ownership by hand and fails on anything new:

   compare        any owner comparison, either side: `x.userId === y`,
                  `y !== row.userId` (threads, messages, artifacts, and other
                  per-user rows alike)
   threadUserId   any read of thread.userId (aliases like
                  `userId: thread.userId` included)
   threadsByUser  a threads query on a by_user* index (owner-scoped listing)

   Each file is tagged:
   ACCESS     the access function itself
   MIGRATE    must move to decideThreadAccess before FES_THREAD_AUDIENCES
              can be turned on (design doc, section 4.2)
   OWNER      owner only on purpose (queue, locks, usage, memory, search,
              folders, live bindings)
   RESOURCE   a per-user resource that is not chat data (connectors, MCP
              servers, skills, memories, seats)

   compare is not counted under procurement/, serviceRequests/ and
   modulePreferences/, or in the file workspaceModules.ts: those module records have their own permission model
   (they never grant chat access). threadUserId and threadsByUser are
   counted everywhere. Counts must match exactly: a new site fails, and so
   does a stale allowance (a site migrated: lower its count and its note). */

type Counts = { compare?: number; threadUserId?: number; threadsByUser?: number };

const KNOWN: Readonly<Record<string, Counts & { tag: "ACCESS" | "MIGRATE" | "OWNER" | "RESOURCE" }>> = {
  "sharing/threadAccess.ts": { tag: "ACCESS", compare: 1, threadUserId: 2 },

  "messages.ts": { tag: "MIGRATE", compare: 1, threadsByUser: 1 }, // getStreamBody; recentUsage listing is OWNER
  "inference.ts": { tag: "MIGRATE", compare: 1 }, // stream HTTP assistant.userId
  "membership/turnAccess.ts": { tag: "MIGRATE", compare: 1, threadUserId: 1 },
  // Approvals are owner only. compare 9 includes approvalStillBound (the
  // last check before an approved call is sent: the row is the caller's);
  // threadUserId 3 includes threadRunsAsAgent (resolves the chat's agent
  // for its owner, so a deleted agent reads as plain).
  "agentApprovals.ts": { tag: "MIGRATE", compare: 9, threadUserId: 3 },
  "compaction.ts": { tag: "MIGRATE", compare: 3, threadUserId: 4 },
  "documents.ts": { tag: "MIGRATE", compare: 4 },
  "html.ts": { tag: "MIGRATE", compare: 2 },
  // Live bindings run on the owner's connectors. compare 2: artifactBindings
  // (the artifact is the caller's), chartBinding (the message is the
  // caller's).
  "artifactData.ts": { tag: "OWNER", compare: 2 },
  // liveParentThread: the artifact's chat is the named person's. Share links
  // and late writes use it, so what an owner opens also asks chatCompany.ts.
  "artifactParent.ts": { tag: "OWNER", compare: 1, threadUserId: 1 },
  "turns.ts": { tag: "RESOURCE", compare: 2 }, // the poster's own MCP servers and skill installs
  "agents.ts": { tag: "RESOURCE", compare: 3 }, // the caller's own agents
  "hostApps/sessions.ts": { tag: "RESOURCE", compare: 1 }, // a sign-in is taken only by the person it was made for
  "hostApps/links.ts": { tag: "RESOURCE", compare: 1 }, // an operator repeating a link that is there already

  // The caller's own sidebar and incognito purge.
  // compare 8: listFolderPage (folder owner; each row's owner),
  //   getForCurrentUser, existsForCurrentUser, getManyForCurrentUser,
  //   setFolder (folder owner), purgeIncognito, forkSharedThread (whether the
  //   copied words are the reader's own; it grants nothing).
  // threadUserId 5: the five thread rows among those (listFolderPage rows,
  //   getForCurrentUser, existsForCurrentUser, getManyForCurrentUser,
  //   purgeIncognito).
  // threadsByUser 6: listForCurrentUser, listPage, listPinnedForCurrentUser,
  //   runningThreadIds, setPinned, purgeIncognito.
  // existsForCurrentUser (from main, compare 1 and threadUserId 1) is owner
  // only on purpose while the flag is off; it must be routed through the
  // read helper (decideThreadAccess "read") before activation (design doc,
  // section 4.2).
  "threads.ts": { tag: "OWNER", compare: 8, threadUserId: 5, threadsByUser: 6 },
  "messageQueue.ts": { tag: "OWNER", compare: 2 }, // + a repeated enqueue matches only the caller's own queued row (clientSendId)
  "lockedThreads.ts": { tag: "OWNER", compare: 3, threadUserId: 3 }, // +1 turnStillAllowed: a locked turn re-checks its owner mid-stream
  "userMemory.ts": { tag: "OWNER", compare: 1, threadUserId: 1 },
  "memoryIndex.ts": { tag: "OWNER", compare: 1, threadUserId: 1, threadsByUser: 1 },
  "historySearch.ts": { tag: "OWNER", compare: 1, threadUserId: 1 },
  "folders.ts": { tag: "OWNER", compare: 1 },
  "serviceRequests/requests.ts": { tag: "OWNER", threadUserId: 1 }, // links a request to the creator's own chat

  "memory.ts": { tag: "RESOURCE", compare: 3 },
  "customSkills.ts": { tag: "RESOURCE", compare: 1 },
  "skills.ts": { tag: "RESOURCE", compare: 1 },
  "skillStore.ts": { tag: "RESOURCE", compare: 2 },
  "integrations.ts": { tag: "RESOURCE", compare: 2 },
  // compare 2: getScanFlow and finishScanSignIn (the caller started this sign-in).
  "integrationScan.ts": { tag: "RESOURCE", compare: 2 },
  "mcpServers.ts": { tag: "RESOURCE", compare: 4 },
  // compare 3: startOAuth and disconnectOAuth (the server is the caller's),
  // finishOAuth (the caller started this sign-in).
  "mcpOAuthFlow.ts": { tag: "RESOURCE", compare: 3 },
  // compare 3: connectConfig (the connector is the caller's), disconnectRow
  // (the row is the caller's; a late revoke only touches the caller's own
  // cleanup entry). disconnect's owner check moved from flow.ts into
  // rows.disconnectRow.
  "connectors/rows.ts": { tag: "RESOURCE", compare: 3 },
  // compare 1: dismissRevocation (the cleanup entry is the caller's).
  "connectors/overview.ts": { tag: "RESOURCE", compare: 1 },
  // compare 2: connectorStillCurrent and usableNow (the connection is still
  // this person's).
  "connectors/stillConnected.ts": { tag: "RESOURCE", compare: 2 },
  // compare 1: finishConnection (the caller started this sign-in).
  "connectors/finish.ts": { tag: "RESOURCE", compare: 1 },
  "membership/access.ts": { tag: "RESOURCE", compare: 1 },
  "membership/admin.ts": { tag: "RESOURCE", compare: 1 },
  "membership/guard.ts": { tag: "RESOURCE", compare: 2 },
  // An invite that answers an access request is for the account that asked.
  "membership/invites.ts": { tag: "RESOURCE", compare: 1 },
  // Seats, not chats. compare 3: list (the caller's own seat always lists;
  // isYou), remove (leaving is a self removal).
  "membership/members.ts": { tag: "RESOURCE", compare: 3 },
  "uploads/ownership.ts": { tag: "RESOURCE", compare: 5 }, // who owns a stored file (claim, mark attached, queue hold and release, delete guards)
  // A company key, not a chat. compare 1: adminSeat (this workspace's owner or admin).
  "workspaceModelKeys/manage.ts": { tag: "RESOURCE", compare: 1 },
};

const PATTERNS: Record<keyof Counts, RegExp> = {
  compare: /\.userId\s*[!=]==|[!=]==\s*[A-Za-z_$][\w$]*\??\.userId\b/g,
  threadUserId: /\bthread\??\.userId\b/g,
  threadsByUser: /query\(\s*"threads"\s*\)\s*\.withIndex\(\s*"by_user/g,
};
const MODULE_DIRS = ["procurement/", "serviceRequests/", "modulePreferences/"];
const MODULE_FILES = new Set(["workspaceModules.ts"]);

const CONVEX = join(import.meta.dir, "..", "convex");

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

export function scan(source: string, file: string): Counts {
  const counts: Counts = {};
  for (const [key, pattern] of Object.entries(PATTERNS) as Array<[keyof Counts, RegExp]>) {
    if (key === "compare" && (MODULE_FILES.has(file) || MODULE_DIRS.some((dir) => file.startsWith(dir)))) continue;
    const found = (source.match(pattern) ?? []).length;
    if (found > 0) counts[key] = found;
  }
  return counts;
}

test("hand-written ownership decisions match the list exactly", () => {
  const mismatched: string[] = [];
  const seen = new Set<string>();
  for (const path of files(CONVEX)) {
    const file = relative(CONVEX, path).replace(/\\/g, "/");
    seen.add(file);
    const counts = scan(readFileSync(path, "utf8"), file);
    for (const key of Object.keys(PATTERNS) as Array<keyof Counts>) {
      const found = counts[key] ?? 0;
      const listed = KNOWN[file]?.[key] ?? 0;
      if (found !== listed) mismatched.push(`${file} ${key}: found ${found}, listed ${listed}`);
    }
  }
  for (const file of Object.keys(KNOWN)) {
    if (!seen.has(file)) mismatched.push(`${file}: listed but missing`);
  }
  expect(mismatched).toEqual([]);
});

test("the scanner sees aliases, reversed comparisons and by_user thread reads", () => {
  expect(scan("if (userId !== thread.userId) {}", "x.ts")).toEqual({ compare: 1, threadUserId: 1 });
  expect(scan("const owner = thread?.userId;", "x.ts")).toEqual({ threadUserId: 1 });
  expect(scan("if (message.userId === me) {}", "x.ts")).toEqual({ compare: 1 });
  expect(scan("if (doc.userId!==me) {}", "x.ts")).toEqual({ compare: 1 });
  expect(
    scan('ctx.db\n  .query("threads")\n  .withIndex("by_user_updated_at", (q) => q)', "x.ts"),
  ).toEqual({ threadsByUser: 1 });
  expect(scan("if (row.userId === me) {}", "procurement/x.ts")).toEqual({});
});
