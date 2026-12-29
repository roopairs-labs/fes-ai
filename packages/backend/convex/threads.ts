import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import {
  PersistentTextStreaming,
  type StreamId,
} from "@convex-dev/persistent-text-streaming";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  createDocumentBody,
  createHtmlBody,
  deleteDocumentBody,
  deleteHtmlBody,
  hasArtifactBody,
  readDocumentBody,
  readHtmlBody,
} from "./artifactContent";
import { uniqueDocumentShortId } from "./documents";
import { approvedCallMayBeSent, rollBackApprovals } from "./agentApprovals";
import { copiedSwitch } from "./aiPlans/moved";
import { settleIfJobDies } from "./jobWatch";
import { removeThread } from "./threadCleanup";
import { clearCompactionSummary, isCompacting } from "./threadCompaction";
import { mayFinishDelete } from "./threadDeletion";
import { clampSearchTerms } from "./searchTerms";
import { modelKeyValidator } from "./validators";
import { BRANCH_TOO_LARGE_ERROR, copiedRowFits } from "./messageLimits";
import { appError, mutationGeneric, queryGeneric } from "./membership/guard";
import { bumpTranscriptRevision, LOCKED_THREAD_TITLE } from "./lockedThreads";
import { isApprovalLine } from "./agentKit/plainWords";
import { hiddenFiles, sharedWords } from "./sharing/hiddenFiles";
import { leftOutCards, withLeftOutNotes } from "./sharing/leftOutCards";
import { chartsIn } from "./sharing/sharedCharts";
import { closedToOwner, newChatCompany, openToOwner } from "./sharing/chatCompany";
import { canUseThread, decideThreadAccess, isBeingDeleted } from "./sharing/threadAccess";
import { codeWithoutOwnFiles, ownFilesIn, withoutOwnFiles, withoutTaggedNames, type OwnFile } from "./sharing/ownFiles";
import { messageFileRefs, recordFileThreads } from "./uploads/ownership";

const persistentTextStreaming = new PersistentTextStreaming(
  components.persistentTextStreaming,
);

const TITLE_FALLBACK = "New thread";
const TITLE_FALLBACK_WORDS = 5;
const TITLE_FALLBACK_MIN_CHARS = 4;

function sanitizeTitle(raw: string) {
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "").trim();
  cleaned = cleaned.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ");
  cleaned = cleaned.replace(/[.!?…]+$/g, "").trim();
  return cleaned;
}

function fallbackTitleFromPrompt(prompt: string) {
  const cleaned = prompt
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[`*_#[\](){}<>|~]/g, " ")
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < TITLE_FALLBACK_MIN_CHARS) {
    return TITLE_FALLBACK;
  }

  const words = cleaned.split(" ").filter(Boolean).slice(0, TITLE_FALLBACK_WORDS);
  const title = words
    .map((word) => {
      const [first = "", ...rest] = word;
      return `${first.toLocaleUpperCase()}${rest.join("").toLocaleLowerCase()}`;
    })
    .join(" ");

  return sanitizeTitle(title) || TITLE_FALLBACK;
}

async function fallbackTitleForThread(ctx: any, thread: any) {
  // A locked thread's name and messages are sealed. Lists call it by the
  // placeholder, and a tab holding the key draws the real name over it.
  if (thread.lock) return LOCKED_THREAD_TITLE;
  if (thread.title.trim()) {
    return thread.title;
  }

  // A thread always opens with the user's message, so the first few rows are
  // plenty — and this runs on every sidebar load for as long as the thread
  // stays untitled (a failed title model leaves one that way for good), so
  // reading ten full message documents to find the first is real money.
  const firstMessages = await ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q: any) => q.eq("threadId", thread._id))
    .take(4);
  const firstUserMessage = firstMessages.find(
    (message: any) => message.role === "user",
  );
  if (firstUserMessage?.sealed) return LOCKED_THREAD_TITLE;
  return fallbackTitleFromPrompt(firstUserMessage?.content ?? "");
}

const RUNNING_STATUSES = new Set(["thinking", "searching", "streaming"]);

/**
 * How stale a thread can be and still plausibly have a turn in flight.
 *
 * Every path that starts one — sendUserMessage, prepareAssistantRetryFromUser,
 * resetAssistantMessage — stamps `updatedAt` on the thread first, and a Convex
 * action tops out at 10 minutes, so anything quieter than this is finished or
 * dead either way.
 *
 * This is what keeps the probe cheap. Asking every thread meant reading its
 * newest assistant message — the fattest documents we store, full reply text
 * plus phases — once per thread, per run. Now it touches only threads that
 * could actually be live.
 */
const RUNNING_PROBE_WINDOW_MS = 15 * 60 * 1000;

// True while the thread's most recent assistant turn is still in flight — used
// to spin a little indicator next to the thread in the sidebar.
async function isThreadRunning(ctx: any, threadId: string) {
  const latestAssistant = await ctx.db
    .query("messages")
    .withIndex("by_thread_role", (q: any) =>
      q.eq("threadId", threadId).eq("role", "assistant"),
    )
    .order("desc")
    .first();
  return latestAssistant != null && RUNNING_STATUSES.has(latestAssistant.status);
}

async function formatThread(ctx: any, thread: any) {
  const title = await fallbackTitleForThread(ctx, thread);
  return {
    id: thread._id,
    title,
    titleStatus: thread.titleStatus ?? "ready",
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    pinnedAt: thread.pinnedAt ?? null,
    model: thread.model ?? null,
    // One that died reads as idle, or the composer would block Send for good.
    compactionStatus:
      thread.compactionStatus === "compacting" && !isCompacting(thread)
        ? "idle"
        : (thread.compactionStatus ?? "idle"),
    compactionBoundary: thread.compactionBoundary ?? null,
    compactionUpdatedAt: thread.compactionUpdatedAt ?? null,
    compactionMarkers: thread.compactionMarkers ?? [],
    shareId: thread.shareId ?? null,
    // Whether the row wears a lock, and the sealed real title a tab holding
    // the key draws in place of the placeholder. The key envelope itself is
    // NOT here — see lockedThreads.lockFor for why.
    locked: Boolean(thread.lock),
    lockedTitle: thread.lockedTitle ?? null,
    folderId: thread.folderId ?? null,
    branchedFromThreadId: thread.branchedFromThreadId ?? null,
  };
}

// Unauthenticated public token — the only gate on /share/{shareId}. 12 chars
// over a 31-symbol alphabet ≈ 59 bits, far too large to brute-force or scrape.
const SHARE_ID_LENGTH = 12;
// Unambiguous alphabet (no 0/O/1/l/I) so share tokens are easy to read/type —
// matches the htmlArtifacts share tokens (see convex/html.ts).
const SHARE_ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

function randomShareToken(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let id = "";
  for (let i = 0; i < length; i += 1) {
    id += SHARE_ID_ALPHABET[bytes[i] % SHARE_ID_ALPHABET.length];
  }
  return id;
}

/** A 5-char public share token not already taken (widens on the rare clash). */
async function uniqueShareId(ctx: any): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = randomShareToken(SHARE_ID_LENGTH);
    const existing = await ctx.db
      .query("threads")
      .withIndex("by_share_id", (q: any) => q.eq("shareId", id))
      .first();
    if (!existing) return id;
  }
  return randomShareToken(SHARE_ID_LENGTH + 3);
}

/** Same, for the htmlArtifacts `shortId` space — used when forking copies vizzes. */
async function uniqueHtmlShortId(ctx: any): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = randomShareToken(SHARE_ID_LENGTH);
    const existing = await ctx.db
      .query("htmlArtifacts")
      .withIndex("by_short_id", (q: any) => q.eq("shortId", id))
      .first();
    if (!existing) return id;
  }
  return randomShareToken(SHARE_ID_LENGTH + 3);
}

async function getCurrentUserId(ctx: any) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("Not authenticated");
  }
  return identity.subject;
}

/* Every caller renames, deletes, shares, pins, files, branches or rolls back
   the chat: "manage", which sharing/threadAccess.ts keeps owner only. */
async function getOwnedThread(ctx: any, threadId: string) {
  const owned = await getOwnedThreadToDelete(ctx, threadId);
  if (isBeingDeleted(owned.thread)) throw new Error("Thread not found");
  return owned;
}

async function getOwnedThreadToDelete(ctx: any, threadId: string) {
  const userId = await getCurrentUserId(ctx);
  const thread = await ctx.db.get(threadId);

  if (!thread || !(await canUseThread(ctx, thread, userId, "manage"))) {
    throw new Error("Thread not found");
  }

  return { thread, userId };
}

/** Incognito chats are never listed, and a deleted one is gone at once, also
 *  while its owner can still undo that. */
const isListed = (thread: Doc<"threads">) =>
  !thread.incognito && !isBeingDeleted(thread);

/**
 * Most threads one sidebar or folder page reads, whatever the client asks
 * for (the client asks for 100 or 50). A fixed read budget per page: each
 * row is a small thread document plus its formatThread lookups. A page a
 * reactive subscription has already journaled keeps its range (endCursor)
 * and can grow past this as threads land inside it.
 */
export const THREAD_PAGE_MAX = 100;

function cappedPage<T extends { numItems: number }>(opts: T): T {
  return { ...opts, numItems: Math.max(1, Math.min(opts.numItems, THREAD_PAGE_MAX)) };
}

/**
 * DEPRECATED: the pre-pagination sidebar (`{}` in, every thread out as an
 * array), kept byte-for-byte as it was before `listPage` so a frontend built
 * before it keeps working: tabs left open across a deploy, and Vercel
 * Instant Rollback, which repoints the web app at an older build while this
 * Convex deployment stays live. Deliberately unbounded, exactly as before.
 * The current frontend uses `listPage`. Remove in a later release, once no
 * deployed frontend calls it.
 */
export const listForCurrentUser = queryGeneric({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    const threads = await ctx.db
      .query("threads")
      .withIndex("by_user_updated_at", (q: any) => q.eq("userId", userId))
      .collect();

    // Incognito threads never surface in history: they exist only to back the
    // live ephemeral session and are purged on exit / next load.
    const sorted = (await openToOwner(ctx, userId, threads))
      .filter(isListed)
      .sort((a: any, b: any) => b.updatedAt - a.updatedAt);
    return await Promise.all(
      sorted.map((thread: any) => formatThread(ctx, thread)),
    );
  },
});

/**
 * The sidebar, one page at a time, most recently active first.
 *
 * Paginated on `by_user_updated_at` so a long history never loads in one go
 * (docs/fes/convex-standard.md R1). The client drives it with
 * `usePaginatedQuery` and asks for the next page as the list scrolls.
 *
 * Deliberately free of anything that changes mid-turn: a reactive query
 * re-runs, and re-sends its result, the moment any document it read is
 * written. The spinner beside a live thread therefore lives in
 * `runningThreadIds` below, where a phase landing costs a handful of ids
 * instead of a page of rows, several times a second.
 *
 * Incognito threads are dropped from each page in TypeScript (there is
 * almost never more than one, and the purge removes it on the next load),
 * so a page can come back a row short. `usePaginatedQuery` copes: the
 * cursor still advances past it.
 */
export const listPage = queryGeneric({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const userId = await getCurrentUserId(ctx);
    const result = await ctx.db
      .query("threads")
      .withIndex("by_user_updated_at", (q: any) => q.eq("userId", userId))
      .order("desc")
      .paginate(cappedPage(paginationOpts));

    // Incognito threads never surface in history: they exist only to back the
    // live ephemeral session and are purged on exit / next load.
    const visible = await openToOwner(ctx, userId, result.page.filter(isListed));
    return {
      ...result,
      page: await Promise.all(
        visible.map((thread: any) => formatThread(ctx, thread)),
      ),
    };
  },
});

/** Most threads one user can pin. Enforced in setPinned, so the pinned
 *  list below is always complete. */
export const PINNED_LIMIT = 100;

/**
 * Every pinned thread, freshest pin first, whatever page it would sit on.
 *
 * The sidebar draws pinned threads in their own group at the top, so an old
 * thread pinned long ago must not wait for the user to scroll its page in.
 * Read straight off `by_user_pinned_at` (unpinned rows have no `pinnedAt`
 * and fall outside the range). setPinned refuses a pin past PINNED_LIMIT,
 * so this take() returns every pin. (Pins made before that limit existed
 * past 100 still show on their page of the listing.)
 */
export const listPinnedForCurrentUser = queryGeneric({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    const pinned = await ctx.db
      .query("threads")
      .withIndex("by_user_pinned_at", (q: any) =>
        q.eq("userId", userId).gt("pinnedAt", 0),
      )
      .order("desc")
      .take(PINNED_LIMIT);
    return await Promise.all(
      (await openToOwner(ctx, userId, pinned))
        .filter(isListed)
        .map((thread: any) => formatThread(ctx, thread)),
    );
  },
});

/**
 * One folder's threads, one page at a time, most recently active first
 * (the order the sidebar draws them in). Each open folder in the sidebar
 * pages its own threads with `usePaginatedQuery`, so a folder fills without
 * the main listing being scrolled that far, and shows "Load more" past its
 * first page. A folder that isn't the caller's reads as empty.
 */
export const listFolderPage = queryGeneric({
  args: { folderId: v.id("folders"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { folderId, paginationOpts }) => {
    const userId = await getCurrentUserId(ctx);
    const folder = await ctx.db.get(folderId);
    if (!folder || folder.userId !== userId) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    const result = await ctx.db
      .query("threads")
      .withIndex("by_folder_updated_at", (q: any) => q.eq("folderId", folderId))
      .order("desc")
      .paginate(cappedPage(paginationOpts));
    const visible = (await openToOwner(ctx, userId, result.page)).filter(
      (thread: any) => thread.userId === userId && isListed(thread),
    );
    return {
      ...result,
      page: await Promise.all(visible.map((thread: any) => formatThread(ctx, thread))),
    };
  },
});

/**
 * One of the caller's threads in sidebar shape, or null when it isn't theirs
 * (or is incognito, which the sidebar never shows). For screens that need a
 * thread the paged sidebar may not have loaded yet: the open thread, the
 * share menu, the lock flow reading the title it seals.
 */
export const getForCurrentUser = queryGeneric({
  /* A string, not v.id: it is fed straight from the /thread/<id> URL, and
     a typo or a truncated link must read as "not found" (null), not throw
     a validator error into the app shell. */
  args: { threadId: v.string() },
  handler: async (ctx, { threadId: raw }) => {
    const userId = await getCurrentUserId(ctx);
    const threadId = ctx.db.normalizeId("threads", raw);
    if (!threadId) return null;
    const thread = await ctx.db.get(threadId);
    if (!thread || thread.userId !== userId || !isListed(thread)) return null;
    if (await closedToOwner(ctx, thread, userId)) return null;
    return await formatThread(ctx, thread);
  },
});

/**
 * Whether a /thread/<id> URL points at one of the caller's chats: what the
 * chat view's "Chat not found" pane is decided from. Unlike
 * getForCurrentUser this counts incognito chats (the caller's own, just
 * never listed), so an owned incognito chat opened by URL stays usable.
 * Takes a string and answers false for a malformed or truncated id, a
 * deleted chat or another account's thread, never throwing.
 */
export const existsForCurrentUser = queryGeneric({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId: raw }) => {
    const userId = await getCurrentUserId(ctx);
    const threadId = ctx.db.normalizeId("threads", raw);
    if (!threadId) return false;
    const thread = await ctx.db.get(threadId);
    if (thread === null || thread.userId !== userId || isBeingDeleted(thread)) return false;
    return !(await closedToOwner(ctx, thread, userId));
  },
});

/** Most thread ids getManyForCurrentUser resolves per call. */
const GET_MANY_LIMIT = 50;

/**
 * Several of the caller's threads in sidebar shape, in the order asked,
 * skipping any that aren't theirs or are incognito. For search hits on
 * threads the paged sidebar hasn't loaded.
 */
export const getManyForCurrentUser = queryGeneric({
  args: { threadIds: v.array(v.id("threads")) },
  handler: async (ctx, { threadIds }) => {
    const userId = await getCurrentUserId(ctx);
    const rows = await Promise.all(
      threadIds.slice(0, GET_MANY_LIMIT).map((id) => ctx.db.get(id)),
    );
    const mine = rows.filter(
      (thread: any) => thread && thread.userId === userId && isListed(thread),
    );
    const open: any[] = await openToOwner(ctx, userId, mine as any[]);
    return await Promise.all(open.map((thread) => formatThread(ctx, thread)));
  },
});

/** Most title hits searchTitles returns. */
const TITLE_SEARCH_LIMIT = 50;
/**
 * Rows searchTitles reads before filtering. Locked and incognito threads
 * can't be excluded inside the search index (a search filter only does
 * equality, and "no lock" / "not incognito" each span several stored
 * values), so it over-fetches and filters afterward. Up to
 * TITLE_SEARCH_SCAN - TITLE_SEARCH_LIMIT hidden rows can outrank real hits
 * without crowding any out; a fixed read budget either way.
 */
const TITLE_SEARCH_SCAN = 250;

/**
 * The caller's threads whose title matches, best match first, off the
 * `search_title` index: the search modal's title results across the whole
 * history, without paging the sidebar through it. Locked threads are
 * skipped (the server only holds their placeholder title; a tab with the
 * key matches their real title locally), as are incognito ones.
 *
 * Matching is Convex full-text: whole words, the last one as a prefix
 * ("comp" finds "Compressor warranty", "ressor" does not). The search modal
 * also substring-matches the threads the sidebar has already loaded and
 * shows the union of both, so a mid-word fragment still finds recent
 * threads; older ones answer to word prefixes only.
 */
export const searchTitles = queryGeneric({
  args: { query: v.string() },
  handler: async (ctx, { query }) => {
    const userId = await getCurrentUserId(ctx);
    // At most 16 terms reach the index (see searchTerms.ts).
    const text = clampSearchTerms(query).text;
    if (!text) return [];
    const hits = await ctx.db
      .query("threads")
      .withSearchIndex("search_title", (q: any) =>
        q.search("title", text).eq("userId", userId),
      )
      .take(TITLE_SEARCH_SCAN);
    return await Promise.all(
      (await openToOwner(ctx, userId, hits))
        .filter((thread: any) => isListed(thread) && !thread.lock)
        .slice(0, TITLE_SEARCH_LIMIT)
        .map((thread: any) => formatThread(ctx, thread)),
    );
  },
});

/** Most threads a single user could plausibly touch in the probe window. */
const RUNNING_PROBE_LIMIT = 50;

/**
 * Which threads have a turn in flight right now: the sidebar spinners, and
 * the prefetcher's "leave this one alone for now" signal.
 *
 * Split off from the listing on purpose. This is the part that churns (every
 * phase, every status change, several times a second while a reply writes
 * itself), so it is kept as small as a query can be: only threads touched in
 * the last quarter hour are read, straight off the `by_user_updated_at`
 * range, and the answer is a list of ids.
 */
export const runningThreadIds = queryGeneric({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    const cutoff = Date.now() - RUNNING_PROBE_WINDOW_MS;
    const candidates = await ctx.db
      .query("threads")
      .withIndex("by_user_updated_at", (q: any) =>
        q.eq("userId", userId).gte("updatedAt", cutoff),
      )
      .order("desc")
      .take(RUNNING_PROBE_LIMIT);

    const running = await Promise.all(
      (await openToOwner(ctx, userId, candidates))
        .filter((thread: any) => !thread.incognito)
        .map(async (thread: any) =>
          (await isThreadRunning(ctx, thread._id)) ? thread._id : null,
        ),
    );
    return running.filter((id: string | null): id is string => id !== null);
  },
});

export const updateThread = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    title: v.string(),
  },
  handler: async (ctx, { threadId, title }) => {
    const { thread } = await getOwnedThread(ctx, threadId);
    // A locked thread's name is sealed (lockedThreads.setLockedTitle). A
    // plain rename would write the real name here in the clear.
    if (thread.lock) {
      throw new ConvexError("This chat is locked. Rename it from the lock menu.");
    }
    const trimmed = title.trim();
    if (!trimmed) {
      throw new Error("Title cannot be empty");
    }
    await ctx.db.patch(threadId, {
      title: trimmed,
      titleStatus: "ready",
      updatedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Name the thread again, this time from everything in it.
 *
 * The first title is guessed from the opening message alone, which ages badly
 * once a chat wanders. Flipping `titleStatus` here is what lights the shimmer;
 * the scheduled action does the thinking and clears it.
 */
export const regenerateTitle = mutationGeneric({
  args: {
    threadId: v.id("threads"),
  },
  handler: async (ctx, { threadId }) => {
    const { thread, userId } = await getOwnedThread(ctx, threadId);
    // Incognito threads are never named by a model, and never will be —
    // neither is a locked one, whose messages are ciphertext to the server.
    if (thread.incognito || thread.lock) {
      return null;
    }
    await ctx.db.patch(threadId, { titleStatus: "generating" });
    const job = await ctx.scheduler.runAfter(0, internal.replyJobs.regenerateThreadTitle, {
      threadId,
      userId,
    });
    await settleIfJobDies(ctx, job, internal.inference.finishTitleRegeneration, { threadId });
    return null;
  },
});

export const setPinned = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    pinned: v.boolean(),
  },
  handler: async (ctx, { threadId, pinned }) => {
    const { thread, userId } = await getOwnedThread(ctx, threadId);
    // The pinned group reads at most PINNED_LIMIT rows, so a pin past it is
    // refused here, with a message, rather than silently not shown.
    if (pinned && thread.pinnedAt === undefined) {
      const already = await ctx.db
        .query("threads")
        .withIndex("by_user_pinned_at", (q: any) =>
          q.eq("userId", userId).gt("pinnedAt", 0),
        )
        .take(PINNED_LIMIT);
      if (already.length >= PINNED_LIMIT) {
        throw appError(
          "PIN_LIMIT",
          `You can pin up to ${PINNED_LIMIT} chats. Unpin one first.`,
        );
      }
    }
    await ctx.db.patch(threadId, {
      pinnedAt: pinned ? Date.now() : undefined,
    });
    return null;
  },
});

/** Moves a thread into a folder (or out of any folder with `folderId: null`). */
export const setFolder = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    folderId: v.union(v.id("folders"), v.null()),
  },
  handler: async (ctx, { threadId, folderId }) => {
    const { userId } = await getOwnedThread(ctx, threadId);
    if (folderId) {
      const folder = await ctx.db.get(folderId);
      if (!folder || folder.userId !== userId) {
        throw new Error("Folder not found");
      }
    }
    await ctx.db.patch(threadId, { folderId: folderId ?? undefined });
    return null;
  },
});

export const setModel = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    model: modelKeyValidator,
  },
  handler: async (ctx, { threadId, model }) => {
    await getOwnedThread(ctx, threadId);
    await ctx.db.patch(threadId, { model });
    return null;
  },
});

/** Finishes a delete whose Undo ran out. False when it was undone, or started
 *  again, in another tab: the chat stays. */
export const deleteThread = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    // Which delete this is (threadDeletion.start). Older tabs send none.
    attempt: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { threadId, attempt }) => {
    await getOwnedThreadToDelete(ctx, threadId);
    if (!(await mayFinishDelete(ctx, threadId, attempt))) return false;
    /* Uploaded files stay: other chats may show the same one by storageId.
       Documents and pages go, since fork and branch copy those into new rows. */
    await removeThread(ctx, { threadId, purge: false });
    return true;
  },
});

/**
 * Scrub incognito threads for the current user. With a `threadId`, purges just
 * that one (only if it's the user's own incognito thread — otherwise a no-op,
 * so this can never touch a real conversation). Without one, purges every
 * incognito thread the user has, which is how a fresh load / re-entry guarantees
 * no ephemeral chat ever lingers. `keep` names the ones open in other tabs.
 */
export const purgeIncognito = mutationGeneric({
  args: {
    threadId: v.optional(v.id("threads")),
    keep: v.optional(v.array(v.id("threads"))),
  },
  handler: async (ctx, { threadId, keep = [] }) => {
    const userId = await getCurrentUserId(ctx);

    let targets: any[];
    if (threadId) {
      const thread = await ctx.db.get(threadId);
      targets =
        thread && thread.userId === userId && thread.incognito ? [thread] : [];
    } else {
      const threads = await ctx.db
        .query("threads")
        .withIndex("by_user_incognito", (q: any) =>
          q.eq("userId", userId).eq("incognito", true),
        )
        .collect();
      targets = threads.filter((thread: any) => !keep.includes(thread._id));
    }

    for (const thread of targets) {
      await removeThread(ctx, { threadId: thread._id, purge: true });
    }

    return { purged: targets.length };
  },
});

/**
 * Mint (or return the existing) public share token for a thread the user owns.
 * Idempotent: sharing an already-shared thread just hands back the same token,
 * so the link is stable and "share" never creates duplicates. The token is the
 * gate — see {@link getSharedThread}, which reads the thread unauthenticated.
 */
export const shareThread = mutationGeneric({
  args: {
    threadId: v.id("threads"),
  },
  handler: async (ctx, { threadId }) => {
    const { thread } = await getOwnedThread(ctx, threadId);
    // A public link would hand out the conversation the lock exists to keep
    // in one pair of hands — and a viewer has no key to render it with anyway.
    if (thread.lock) {
      throw new ConvexError("You cannot share a locked chat.");
    }
    // Incognito chats are purged on exit; a public link to one would outlive
    // the promise that it leaves no record.
    if (thread.incognito) {
      throw new ConvexError("You cannot share an incognito chat.");
    }

    /* Every completed artifact gets its own public token alongside the
       thread's, so the shared page and the markdown transcript can hand
       out working /doc and /visual links. Runs on re-share too —
       artifacts born after the first share still get theirs. */
    const [docs, html] = await Promise.all([
      ctx.db
        .query("documents")
        .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
        .collect(),
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
        .collect(),
    ]);
    for (const doc of docs) {
      if (!doc.shortId && hasArtifactBody(doc)) {
        await ctx.db.patch(doc._id, {
          shortId: await uniqueDocumentShortId(ctx as any),
        });
      }
    }
    for (const artifact of html) {
      /* An artifact that reads live integration data has no public page —
         getSharedArtifact refuses to serve it — so minting a token for one
         would only ever produce a link that says "not available". */
      if ((artifact.bindings?.length ?? 0) > 0) continue;
      if (!artifact.shortId && artifact.status === "complete") {
        await ctx.db.patch(artifact._id, {
          shortId: await uniqueHtmlShortId(ctx),
        });
      }
    }

    if (thread.shareId) {
      return { shareId: thread.shareId };
    }
    const shareId = await uniqueShareId(ctx);
    await ctx.db.patch(threadId, { shareId });
    return { shareId };
  },
});

/**
 * Revoke a thread's public share link. The token is cleared so the shared page
 * 404s; sharing again later mints a fresh token.
 */
export const unshareThread = mutationGeneric({
  args: {
    threadId: v.id("threads"),
  },
  handler: async (ctx, { threadId }) => {
    await getOwnedThread(ctx, threadId);
    await ctx.db.patch(threadId, { shareId: undefined });
    return null;
  },
});

/** Whether a document can leave its chat, on the share page or in a copy. One
 *  that is still being written can't. */
function isFinishedDocument(doc: any) {
  return doc.status !== "streaming" && hasArtifactBody(doc);
}

/**
 * The share page's cards for one message, pointed at the fork's own copies. A
 * card takes its title and mode from the copied file, as the page does. One
 * whose file was not copied is dropped. A chart is all in its card.
 */
function forkArtifactPhases(phases: any[] | undefined, copies: Map<string, any>) {
  const out: any[] = [];
  for (const phase of phases ?? []) {
    const [drawn] = chartsIn([phase]);
    if (drawn && !drawn.live) {
      const { chart, contentOffset } = drawn;
      out.push({ kind: "chart", chart, ...(contentOffset !== null ? { contentOffset } : {}) });
      continue;
    }
    const [card] = publicArtifactPhases([phase]);
    const copy = card && copies.get(card.refId);
    if (!copy) continue;
    out.push({
      kind: card.kind,
      op: card.op,
      ...copy,
      ...(card.editCount !== null ? { editCount: card.editCount } : {}),
      ok: true,
      pending: false,
      ...(card.contentOffset !== null
        ? { contentOffset: card.contentOffset }
        : {}),
    });
  }
  return out;
}

/**
 * Ties copied files to the copied reply that made them, or else the first one
 * with a card for them. Rolling back past that reply then removes them, as it
 * does in the chat they came from.
 */
async function linkCopiedFiles(ctx: any, messageId: string, phases: any[]) {
  for (const { documentId, htmlId } of phases) {
    const fileId = documentId ?? htmlId;
    const file = fileId ? await ctx.db.get(fileId) : null;
    if (file && !file.createdByMessageId) {
      await ctx.db.patch(fileId, { createdByMessageId: messageId });
    }
  }
}

/**
 * Copy a public shared thread into a fresh thread the current user owns, so a
 * visitor can keep the conversation going ("fork this chat"). Mirrors what the
 * share page shows: message text + the documents and visualizations a message
 * has a card for — deep-copied into new owned rows, with phase references
 * remapped and fresh public tokens minted. A photo or file sent with a question
 * is only named (hiddenFiles), and so is a card that isn't shown, such as a
 * company list (withLeftOutNotes). Generated pictures, reasoning, search sources, tool
 * calls, the model and stream state are all dropped. Returns the new thread id.
 */
export const forkSharedThread = mutationGeneric({
  args: {
    shareId: v.string(),
  },
  handler: async (ctx, { shareId }) => {
    const userId = await getCurrentUserId(ctx);

    const source = await ctx.db
      .query("threads")
      .withIndex("by_share_id", (q: any) => q.eq("shareId", shareId))
      .first();
    // A token minted before shareThread refused incognito chats still exists;
    // it must not copy one out.
    if (!source || !isListed(source)) {
      throw new Error("This shared conversation isn't available.");
    }

    const now = Date.now();
    const [messages, docs, html] = await Promise.all([
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q: any) =>
          q.eq("threadId", source._id),
        )
        .collect(),
      ctx.db
        .query("documents")
        .withIndex("by_thread", (q: any) => q.eq("threadId", source._id))
        .collect(),
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q: any) => q.eq("threadId", source._id))
        .collect(),
    ]);

    const { shown, fileIds } = sharePageContents(messages);
    const files = await ownFilesIn(ctx, messages);

    // Marks what another person wrote or made. In a copy of the visitor's own
    // chat, that is only what was already marked.
    const mark = (row: any) =>
      source.userId !== userId || row.fromSharedChat ? { fromSharedChat: true } : {};

    const newThreadId = await ctx.db.insert("threads", {
      userId,
      title: source.title?.trim() || "Shared conversation",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
      model: "Auto",
      ...(await newChatCompany(ctx, userId)),
    });

    // Deep-copy the artifacts into new owned rows so the forked thread's cards
    // read live rows the user actually owns; remember what each card points at.
    const copies = new Map<string, any>();
    for (const doc of docs) {
      if (!fileIds.has(doc._id as string)) continue;
      if (!isFinishedDocument(doc)) continue;
      const body = sharedDocument(doc, await readDocumentBody(ctx, doc), files);
      if (!body.trim()) continue;
      const id = await ctx.db.insert("documents", {
        threadId: newThreadId,
        userId,
        title: doc.title,
        contentId: await createDocumentBody(ctx, body),
        hasContent: true,
        format: doc.format ?? "markdown",
        ...(doc.fileName ? { fileName: doc.fileName } : {}),
        ...(doc.language ? { language: doc.language } : {}),
        status: "complete",
        shortId: await uniqueDocumentShortId(ctx as any),
        updatedAt: now,
        ...mark(doc),
      });
      copies.set(doc._id as string, { documentId: id, title: doc.title });
    }

    for (const viz of html) {
      if (!fileIds.has(viz._id as string)) continue;
      // The page shows a locked card for one that reads live data, not its body.
      if ((viz.bindings?.length ?? 0) > 0) continue;
      if (viz.status !== "complete" || !hasArtifactBody(viz)) continue;
      const body = await readHtmlBody(ctx, viz);
      if (!body) continue;
      const id = await ctx.db.insert("htmlArtifacts", {
        threadId: newThreadId,
        userId,
        kind: viz.kind,
        ...(viz.runtime ? { runtime: viz.runtime } : {}),
        title: viz.title,
        contentId: await createHtmlBody(ctx, codeWithoutOwnFiles(body, files)),
        hasContent: true,
        status: "complete",
        shortId: await uniqueHtmlShortId(ctx),
        updatedAt: now,
        ...mark(viz),
      });
      copies.set(viz._id as string, {
        htmlId: id,
        title: viz.title,
        mode: viz.kind,
      });
    }

    // Copy the conversation, mirroring the share view: message text + the
    // (remapped) document/HTML phases only. Original timestamps are kept so the
    // history stays ordered and the visitor's seeded message lands after it.
    let copied = 0;
    for (const message of shown) {
      const reply = withLeftOutNotes(sharedContent(message, files), sharedPhases(message, files));
      const phases = forkArtifactPhases(reply.phases, copies);
      const attachments = hiddenFiles(message);
      const hasText = Boolean(reply.content.trim());
      if (!hasText && phases.length === 0 && attachments.length === 0) continue;
      const messageId = await ctx.db.insert("messages", {
        threadId: newThreadId,
        userId,
        role: message.role,
        content: reply.content,
        createdAt: message.createdAt,
        updatedAt: now,
        ...mark(message),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(message.role === "assistant"
          ? { status: "complete" as const, phases }
          : {}),
      });
      await linkCopiedFiles(ctx, messageId, phases);
      copied += 1;
    }

    return { threadId: newThreadId, messageCount: copied };
  },
});

/**
 * Remap a source message's phases for a branch. Unlike a share fork, a branch
 * stays inside the owner's account, so every phase kind survives (reasoning,
 * sources, tool calls, weather, images) — only document/HTML phases need their
 * ids pointed at the freshly-copied artifact rows. Doc/html phases whose target
 * didn't copy (failed or empty artifacts) are dropped rather than left pointing
 * across threads, and pending phases from an interrupted run have nothing to
 * show, so they're dropped too.
 */
async function branchArtifactPhases(
  ctx: any,
  phases: any[] | undefined,
  docIdMap: Map<string, any>,
  htmlIdMap: Map<string, any>,
) {
  if (!phases?.length) return [];
  const out: any[] = [];
  for (const phase of phases) {
    if (phase.pending) continue;
    if (phase.kind === "document") {
      const mapped = phase.documentId
        ? docIdMap.get(phase.documentId as string)
        : undefined;
      if (!mapped) continue;
      out.push({ ...phase, documentId: mapped });
    } else if (phase.kind === "html") {
      const mapped = phase.htmlId
        ? htmlIdMap.get(phase.htmlId as string)
        : undefined;
      if (!mapped) continue;
      out.push({ ...phase, htmlId: mapped });
    } else if (phase.kind === "approval") {
      // An approval belongs to the chat it was raised in. The copy keeps the
      // record but loses the id, so it can't be answered or run from here. A
      // card still open reads as cancelled, unless its call may have gone out.
      const { approvalId, expiresAt: _lapsed, currentValues: _originalRead, ...rest } = phase;
      if (rest.outcome || rest.decision === "denied") {
        out.push(rest);
        continue;
      }
      const mayBeSent =
        rest.decision === "approved" && (await approvedCallMayBeSent(ctx, approvalId));
      out.push({ ...rest, outcome: mayBeSent ? "unknown" : "cancelled" });
    } else {
      out.push(phase);
    }
  }
  return out;
}

/**
 * Branch the conversation into a brand-new thread at a checkpoint message: the
 * history up to and including that message is copied, everything after it stays
 * behind. The copy keeps what the owner already sees — the chat's agent and its
 * limits, attachments, mention chips, phases (with document/HTML artifacts
 * deep-copied and remapped) and per-message model settings — but drops stream
 * state and billing so nothing double-counts. Returns the new thread id; the
 * client navigates straight to it.
 */
export const branchThread = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    messageId: v.id("messages"),
  },
  handler: async (ctx, { threadId, messageId }) => {
    const { thread, userId } = await getOwnedThread(ctx, threadId);
    // An incognito chat is a promise that nothing outlives the session —
    // branching it into a persistent thread would quietly break that.
    if (thread.incognito) {
      throw new Error("Incognito chats can't be branched.");
    }
    // The copy would land in a thread with no lock of its own, in the clear.
    if (thread.lock) {
      throw new ConvexError("You cannot branch a locked chat.");
    }

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q: any) => q.eq("threadId", threadId))
      .collect();
    const checkpointIndex = messages.findIndex(
      (message: any) => message._id === messageId,
    );
    if (checkpointIndex === -1) {
      throw new Error("Message not found");
    }
    // A failed reply stays behind, and so does a file only it shows.
    const source = messages
      .slice(0, checkpointIndex + 1)
      .filter((message: any) => message.role !== "assistant" || message.status !== "error");

    const now = Date.now();
    const newThreadId = await ctx.db.insert("threads", {
      userId,
      title: thread.title?.trim() || "New thread",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
      model: thread.model ?? "Auto",
      ...(thread.agentId ? { agentId: thread.agentId } : {}),
      branchedFromThreadId: threadId,
      ...(await newChatCompany(ctx, userId)),
      appRecord: thread.appRecord,
    });

    // Only artifacts the copied turns actually reference come along — a doc
    // authored after the checkpoint belongs to the future the branch left off.
    const referencedDocIds = new Set<string>();
    const referencedHtmlIds = new Set<string>();
    for (const message of source) {
      for (const phase of message.phases ?? []) {
        if (phase.kind === "document" && phase.documentId) {
          referencedDocIds.add(phase.documentId as string);
        } else if (phase.kind === "html" && phase.htmlId) {
          referencedHtmlIds.add(phase.htmlId as string);
        }
      }
    }

    const docIdMap = new Map<string, any>();
    for (const docId of referencedDocIds) {
      const doc = await ctx.db.get(docId as any);
      if (!doc || doc.threadId !== threadId) continue;
      if (!isFinishedDocument(doc)) continue;
      const body = await readDocumentBody(ctx, doc);
      if (!body.trim()) continue;
      const id = await ctx.db.insert("documents", {
        threadId: newThreadId,
        userId,
        title: doc.title,
        contentId: await createDocumentBody(ctx, body),
        hasContent: true,
        format: doc.format ?? "markdown",
        ...(doc.fileName ? { fileName: doc.fileName } : {}),
        ...(doc.language ? { language: doc.language } : {}),
        status: "complete",
        shortId: await uniqueDocumentShortId(ctx as any),
        updatedAt: now,
        ...(doc.fromSharedChat ? { fromSharedChat: true } : {}),
      });
      docIdMap.set(docId, id);
    }

    const htmlIdMap = new Map<string, any>();
    for (const htmlId of referencedHtmlIds) {
      const viz = await ctx.db.get(htmlId as any);
      if (!viz || viz.threadId !== threadId) continue;
      if (viz.status !== "complete" || !hasArtifactBody(viz)) continue;
      const body = await readHtmlBody(ctx, viz);
      if (!body) continue;
      const id = await ctx.db.insert("htmlArtifacts", {
        threadId: newThreadId,
        userId,
        kind: viz.kind,
        ...(viz.runtime ? { runtime: viz.runtime } : {}),
        ...(viz.bindings ? { bindings: viz.bindings } : {}),
        title: viz.title,
        contentId: await createHtmlBody(ctx, body),
        hasContent: true,
        status: "complete",
        shortId: await uniqueHtmlShortId(ctx),
        updatedAt: now,
        ...(viz.fromSharedChat ? { fromSharedChat: true } : {}),
      });
      htmlIdMap.set(htmlId, id);
    }

    // Copy the conversation. Original createdAt is kept so ordering holds and
    // fresh sends land after the copied history. Attachments ride along by
    // reference: regular thread deletion never touches blobs, and a lock or
    // incognito purge keeps bytes another chat still shows, so the branch is
    // recorded on each file below (uploads/ownership.ts). Stream ids, usage costs and legacy
    // memory pointers stay behind — the branch never re-bills or re-streams.
    let copied = 0;
    for (const message of source) {
      const phases = await branchArtifactPhases(ctx, message.phases, docIdMap, htmlIdMap);
      const hasText = Boolean(message.content && message.content.trim());
      const hasAttachments = (message.attachments?.length ?? 0) > 0;
      if (!hasText && phases.length === 0 && !hasAttachments) continue;
      const copy = {
        threadId: newThreadId,
        userId,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
        updatedAt: now,
        ...(hasAttachments ? { attachments: message.attachments } : {}),
        ...(message.integrations ? { integrations: message.integrations } : {}),
        ...(message.skills ? { skills: message.skills } : {}),
        ...(message.fromSharedChat ? { fromSharedChat: true } : {}),
        ...(message.typed === undefined ? {} : { typed: message.typed }),
        ...(thread.appRecord && message.appRecordThreadId === threadId ? { appRecordThreadId: newThreadId } : {}),
        ...(message.role === "assistant"
          ? {
              // A stopped reply stays visibly cut short; everything else copied
              // is settled history, so it lands as complete.
              status:
                message.status === "stopped"
                  ? ("stopped" as const)
                  : ("complete" as const),
              phases,
              ...(message.model ? { model: message.model } : {}),
              ...(message.ownKey === undefined ? {} : { ownKey: message.ownKey }),
              ...(message.switched ? { switched: copiedSwitch(message) } : {}),
              ...(message.thinking !== undefined
                ? { thinking: message.thinking }
                : {}),
              ...(message.search !== undefined
                ? { search: message.search }
                : {}),
              ...(typeof message.outputTokens === "number"
                ? { outputTokens: message.outputTokens }
                : {}),
              ...(typeof message.durationMs === "number"
                ? { durationMs: message.durationMs }
                : {}),
            }
          : {}),
      };
      // Only a copy Convex would refuse outright is refused, and then no
      // branch at all (this mutation writes nothing).
      if (!copiedRowFits(copy)) throw new ConvexError(BRANCH_TOO_LARGE_ERROR);
      const copiedId = await ctx.db.insert("messages", copy);
      await linkCopiedFiles(ctx, copiedId, phases);
      copied += 1;
      // Attachments and copied image phases now show here too.
      await recordFileThreads(
        ctx,
        newThreadId,
        messageFileRefs({ userId, attachments: message.attachments, phases }).ids,
      );
    }

    return { threadId: newThreadId, messageCount: copied };
  },
});

/**
 * Roll the thread back to a checkpoint message: every message after it is
 * deleted, along with the documents/visualizations those deleted turns authored
 * and their persisted stream chunks. Attachment blobs are left alone (branches
 * may share them, and regular thread deletion never scrubs blobs either).
 * Compaction bookkeeping that pointed past the checkpoint is unwound so no
 * marker or boundary dangles at a deleted message.
 */
export const rollbackToMessage = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    messageId: v.id("messages"),
  },
  handler: async (ctx, { threadId, messageId }) => {
    const { thread } = await getOwnedThread(ctx, threadId);

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q: any) => q.eq("threadId", threadId))
      .collect();
    const checkpointIndex = messages.findIndex(
      (message: any) => message._id === messageId,
    );
    if (checkpointIndex === -1) {
      throw new Error("Message not found");
    }
    const doomed = messages.slice(checkpointIndex + 1);
    if (doomed.length === 0) {
      return { deleted: 0 };
    }

    const doomedIds = new Set(doomed.map((message: any) => message._id as string));
    for (const message of doomed) {
      if (message.streamId) {
        try {
          await persistentTextStreaming.deleteStream(
            ctx,
            message.streamId as StreamId,
          );
        } catch {
          // Stream chunks are best-effort to clear; keep deleting regardless.
        }
      }
      await ctx.db.delete(message._id);
    }
    await rollBackApprovals(ctx, threadId, doomedIds);
    // A locked transcript just changed: tabs holding the old revision
    // must not edit or retry against it unseen.
    const revision = thread.lock
      ? await bumpTranscriptRevision(ctx, threadId, thread)
      : undefined;

    // Artifacts authored by the deleted turns go with them — otherwise the
    // toolbar's artifact menu would list documents no message references.
    const [docs, html] = await Promise.all([
      ctx.db
        .query("documents")
        .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
        .collect(),
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
        .collect(),
    ]);
    await Promise.all(
      docs
        .filter(
          (doc: any) =>
            doc.createdByMessageId &&
            doomedIds.has(doc.createdByMessageId as string),
        )
        .map(async (doc: any) => {
          await deleteDocumentBody(ctx, doc);
          await ctx.db.delete(doc._id);
        }),
    );
    await Promise.all(
      html
        .filter(
          (row: any) =>
            row.createdByMessageId &&
            doomedIds.has(row.createdByMessageId as string),
        )
        .map(async (row: any) => {
          await deleteHtmlBody(ctx, row);
          await ctx.db.delete(row._id);
        }),
    );

    const markers = (thread.compactionMarkers ?? []).filter(
      (marker: any) => !doomedIds.has(marker.messageId as string),
    );
    const boundaryDeleted = Boolean(
      thread.compactionBoundary &&
        doomedIds.has(thread.compactionBoundary as string),
    );
    await ctx.db.patch(threadId, {
      updatedAt: Date.now(),
      ...(thread.compactionMarkers &&
      markers.length !== thread.compactionMarkers.length
        ? { compactionMarkers: markers }
        : {}),
      // The summary condensed history up to a boundary that no longer exists —
      // drop it so inference goes back to reading the real messages. It lives
      // in its own row now, so the legacy field is cleared alongside.
      ...(boundaryDeleted
        ? {
            compactionBoundary: undefined,
            compactionSummary: undefined,
            compactionStatus: "idle" as const,
          }
        : {}),
    });
    if (boundaryDeleted) await clearCompactionSummary(ctx, threadId);

    return { deleted: doomed.length, ...(revision ? { revision } : {}) };
  },
});

/**
 * Everything whirl authored in a thread — its documents and visualizations —
 * for the thread toolbar's artifact menu. Auth-scoped: a user only ever sees
 * their own thread's artifacts. Attachments live on the messages themselves, so
 * the client collects those from the loaded message list rather than here.
 */
/** Documents and visualizations each listed per thread in the Files pill. */
const ARTIFACT_LIST_LIMIT = 200;

/** Files copied with a chat all changed at the same moment, so those go by when
 *  they were made. */
function oldestFirst(a: any, b: any) {
  return a.updatedAt - b.updatedAt || a._creationTime - b._creationTime;
}

export const getThreadArtifacts = queryGeneric({
  args: {
    threadId: v.id("threads"),
    // Sent only by clients with the sandboxed preview (see html:getHtmlArtifact).
    sandboxedPreview: v.optional(v.boolean()),
  },
  handler: async (ctx, { threadId, sandboxedPreview }) => {
    const userId = await getCurrentUserId(ctx);
    const thread = await ctx.db.get(threadId);
    const access = await decideThreadAccess(ctx, thread, userId, "read");
    if (!access.allowed) {
      return { documents: [], visualizations: [] };
    }
    /* A reader never gets the legacy public /visual token: it opens for any
       member with the link, outside the chat's audience, and unsharing the
       thread does not clear it. Owners keep it. */
    const owner = access.via === "owner";

    // Bounded: the Files pill reads this on every open thread. A thread with
    // more than ARTIFACT_LIST_LIMIT of either kind lists its most recent.
    const [docs, html] = await Promise.all([
      ctx.db
        .query("documents")
        .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
        .order("desc")
        .take(ARTIFACT_LIST_LIMIT),
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
        .order("desc")
        .take(ARTIFACT_LIST_LIMIT),
    ]);

    /* Note what ISN'T here: a single body. Both rows now carry `hasContent`
       and keep their text in a side table, so listing a thread's artifacts
       costs the metadata and nothing else — and a streaming body no longer
       invalidates this query at all. */
    const documents = docs
      .filter((d: any) => hasArtifactBody(d))
      .sort(oldestFirst)
      .map((d: any) => ({
        id: d._id as string,
        title: d.title?.trim() || "Untitled document",
        format: (d.format ?? "markdown") as "markdown" | "code",
        fileName: (d.fileName ?? null) as string | null,
        language: (d.language ?? null) as string | null,
        updatedAt: d.updatedAt as number,
      }));

    const visualizations = html
      .filter((h: any) => h.status === "complete" && hasArtifactBody(h))
      .sort(oldestFirst)
      .map((h: any) => ({
        id: h._id as string,
        title: h.title?.trim() || "Visualization",
        kind: h.kind as "inline" | "full",
        // Incognito chats' links never open (getSharedArtifact), so no token.
        shortId: owner && !thread.incognito ? ((h.shortId ?? null) as string | null) : null,
        updatedAt: h.updatedAt as number,
      }));

    // Older clients get only visuals with a usable link (html:getHtmlArtifact).
    return {
      documents,
      visualizations: sandboxedPreview ? visualizations : visualizations.filter((h) => h.shortId),
    };
  },
});

// Phases the public share page is allowed to surface: only the artifact cards
// (documents + visualizations). Reasoning text, search sources and MCP/tool names
// are deliberately stripped so a shared link never leaks them. Charts come from
// chartsIn, and leftOutCards names what else isn't there.
function publicArtifactPhases(phases: any[] | undefined) {
  if (!phases?.length) return [];
  const out: Array<{
    kind: "document" | "html";
    refId: string;
    op: "create" | "edit";
    editCount: number | null;
    contentOffset: number | null;
    /** Its place among the reply's cards, for those with no words between. */
    index: number;
  }> = [];
  for (const [index, phase] of phases.entries()) {
    const isDoc = phase.kind === "document" && phase.documentId;
    const isHtml = phase.kind === "html" && phase.htmlId;
    if ((isDoc || isHtml) && phase.ok !== false) {
      out.push({
        kind: phase.kind,
        refId: (isDoc ? phase.documentId : phase.htmlId) as string,
        // Carry the op so a revision renders as a compact "Updated" card in the
        // chat UI — exactly like a live thread — rather than re-rendering the
        // whole artifact a second time.
        op: phase.op === "edit" ? "edit" : "create",
        editCount:
          typeof phase.editCount === "number" ? phase.editCount : null,
        contentOffset:
          typeof phase.contentOffset === "number" ? phase.contentOffset : null,
        index,
      });
    }
  }
  return out;
}

/** What the share page shows of a chat: no failed replies, no lines that name
 *  an approved action's app or tool, and a document or visual only where a
 *  message has a card for it. */
function sharePageContents(messages: any[]) {
  const shown = messages.filter(
    (message) => !isApprovalLine(message) && (message.role !== "assistant" || message.status !== "error"),
  );
  const fileIds = new Set(
    shown.flatMap((message) =>
      publicArtifactPhases(message.phases).map((card) => card.refId),
    ),
  );
  return { shown, fileIds };
}

/** A message's words as a shared chat shows them, without the photos and files
 *  its owner sent. */
const sharedContent = (message: any, files: OwnFile[]) =>
  withoutOwnFiles(message.role === "user" ? withoutTaggedNames(sharedWords(message), files) : message.content, files);

/** Its cards, each still at the same place in those words. */
const sharedPhases = (message: any, files: OwnFile[]): any[] | undefined =>
  message.phases?.map((phase: any) => {
    if (typeof phase.contentOffset !== "number") return phase;
    const before = { ...message, content: message.content.slice(0, phase.contentOffset) };
    return { ...phase, contentOffset: sharedContent(before, files).length };
  });

/** A document, the same way. */
const sharedDocument = (doc: any, body: string, files: OwnFile[]) =>
  doc.format === "code" ? codeWithoutOwnFiles(body, files) : withoutOwnFiles(body, files);

/**
 * Public, UNAUTHENTICATED read of a shared thread by its token — powers
 * {site}/share/{shareId}. The token is the gate: anyone with the link sees a
 * live, read-only view of the conversation (it tracks the real thread). Returns
 * a deliberately trimmed payload — message text + the documents/visualizations
 * whirl authored — and never reasoning, sources, or tool details. A photo or file
 * sent with a question is only named (hiddenFiles), and so is a card that isn't
 * shown, such as a company list (leftOutCards).
 */
export const getSharedThread = queryGeneric({
  args: {
    shareId: v.string(),
    // Sent only by clients with the sandboxed preview (see html:getHtmlArtifact).
    sandboxedPreview: v.optional(v.boolean()),
  },
  handler: async (ctx, { shareId, sandboxedPreview }) => {
    const thread = await ctx.db
      .query("threads")
      .withIndex("by_share_id", (q: any) => q.eq("shareId", shareId))
      .first();
    // Old tokens on incognito chats (minted before shareThread refused them)
    // stop working.
    if (!thread || !isListed(thread)) return null;

    const [rawMessages, docs, html] = await Promise.all([
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q: any) =>
          q.eq("threadId", thread._id),
        )
        .collect(),
      ctx.db
        .query("documents")
        .withIndex("by_thread", (q: any) => q.eq("threadId", thread._id))
        .collect(),
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q: any) => q.eq("threadId", thread._id))
        .collect(),
    ]);

    const { shown, fileIds } = sharePageContents(rawMessages);
    const files = await ownFilesIn(ctx, rawMessages);

    const documents: Record<
      string,
      {
        title: string;
        content: string;
        format: "markdown" | "code";
        fileName: string | null;
        language: string | null;
        shortId: string | null;
      }
    > = {};
    for (const d of docs) {
      if (!fileIds.has(d._id as string) || !isFinishedDocument(d)) continue;
      const body = await readDocumentBody(ctx, d);
      if (!body.trim()) continue;
      const content = sharedDocument(d, body, files);
      documents[d._id as string] = {
        title: d.title?.trim() || "Untitled document",
        content,
        format: d.format ?? "markdown",
        fileName: d.fileName ?? null,
        language: d.language ?? null,
        // The public /doc/{shortId} token — minted by shareThread, so the
        // transcript can link the file directly. One with a hidden photo or
        // file goes without.
        shortId: content === body ? ((d.shortId ?? null) as string | null) : null,
      };
    }

    const visualizations: Record<
      string,
      {
        title: string;
        content: string;
        kind: "inline" | "full";
        runtime: "html" | "react";
        shortId: string | null;
        dataLocked: boolean;
      }
    > = {};
    for (const h of html) {
      if (!fileIds.has(h._id as string)) continue;
      if (h.status !== "complete" || !hasArtifactBody(h)) continue;
      /* An artifact built around the owner's live integration data is
         withheld from a shared transcript exactly like it is from its own
         share link: it renders as a locked card, with no body attached. The
         data could never load for a visitor anyway — but the module that
         frames it is theirs too, and this page is public. */
      if ((h.bindings?.length ?? 0) > 0) {
        visualizations[h._id as string] = {
          title: h.title?.trim() || "Visualization",
          content: "",
          kind: h.kind,
          runtime: h.runtime ?? "html",
          shortId: null,
          dataLocked: true,
        };
        continue;
      }
      const body = await readHtmlBody(ctx, h);
      if (!body) continue;
      const content = codeWithoutOwnFiles(body, files);
      // Like a document, one with a hidden photo or file goes without a link.
      const shortId = content === body ? ((h.shortId ?? null) as string | null) : null;
      // Older clients would open a tokenless body as a raw page with the
      // app's origin: they get only visuals with a link (html:getHtmlArtifact).
      if (!sandboxedPreview && !shortId) continue;
      visualizations[h._id as string] = {
        title: h.title?.trim() || "Visualization",
        content,
        kind: h.kind,
        runtime: h.runtime ?? "html",
        // The public /visual/{shortId} token, so the panel can offer a real
        // shareable link and "open in new tab" — that page is public too.
        shortId,
        dataLocked: false,
      };
    }

    /* Whirl-generated pictures ride two ways: the paint tool's image
       phase (already absolute public storage URLs) and the Image tier's
       assistant attachments (hydrated here). User attachments stay
       private — only assistant rows are read, and hiddenFiles names theirs. */
    const generatedImageUrls = async (m: any): Promise<string[]> => {
      if (m.role !== "assistant") return [];
      const urls: string[] = [];
      for (const phase of m.phases ?? []) {
        if (phase.kind === "image" && phase.ok !== false) {
          for (const url of phase.images ?? []) urls.push(url);
        }
      }
      for (const attachment of m.attachments ?? []) {
        if (!attachment.type?.startsWith("image/")) continue;
        const url = attachment.storageId
          ? await ctx.storage.getUrl(attachment.storageId)
          : (attachment.url ?? null);
        if (url) urls.push(url);
      }
      return urls;
    };

    const messages: Array<{
      id: string;
      role: "user" | "assistant";
      content: string;
      createdAt: number;
      artifacts: ReturnType<typeof publicArtifactPhases>;
      images: string[];
      charts: Pick<ReturnType<typeof chartsIn>[number], "chart" | "contentOffset" | "index">[];
      leftOut: ReturnType<typeof leftOutCards>;
      attachments: ReturnType<typeof hiddenFiles>;
    }> = [];
    for (const m of shown) {
      const phases = sharedPhases(m, files);
      // Only artifacts whose row actually resolved to shareable content.
      const artifacts = publicArtifactPhases(phases).filter((p) =>
        p.kind === "document"
          ? documents[p.refId] !== undefined
          : visualizations[p.refId] !== undefined,
      );
      const charts: (typeof messages)[number]["charts"] = [];
      for (const { chart, contentOffset, index, live } of chartsIn(phases)) {
        if (!live) {
          charts.push({ chart, contentOffset, index });
          continue;
        }
        // Withheld like a visual that reads live data, with the same card.
        const refId = `${m._id}:${index}`;
        visualizations[refId] = { title: chart.title, content: "", kind: "inline", runtime: "html", shortId: null, dataLocked: true };
        artifacts.push({ kind: "html", refId, op: "create", editCount: null, contentOffset, index });
      }
      const images = await generatedImageUrls(m);
      const attachments = hiddenFiles(m);
      const leftOut = leftOutCards(phases);
      const hasText = Boolean(m.content && m.content.trim());
      if (!hasText && [artifacts, images, charts, leftOut, attachments].every(({ length }) => length === 0)) continue;
      messages.push({
        id: m._id as string,
        role: m.role as "user" | "assistant",
        content: sharedContent(m, files),
        createdAt: m.createdAt as number,
        artifacts,
        images,
        charts,
        leftOut,
        attachments,
      });
    }

    return {
      title: thread.title?.trim() || "Shared conversation",
      messages,
      documents,
      visualizations,
    };
  },
});
