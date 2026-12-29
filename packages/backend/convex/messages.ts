import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import {
  PersistentTextStreaming,
  StreamIdValidator,
  type StreamId,
} from "@convex-dev/persistent-text-streaming";

import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { recordPageOf } from "./appRecords/value";
import { resetUsageFunding } from "./billing/usageFunding";
import { asSent, isMovedRun, shownSwitch } from "./aiPlans/moved";
import { billingWorkspaceAtSend } from "./billing/workspace";
import { voidUnusedContinuation } from "./agentApprovals";
import { readableMessage } from "./agentKit/plainWords";
import { requireAgentForUser } from "./agents";
import { isCurrentAttempt } from "./inference/replyAttempt";
import { wholeText } from "./inference/wholeText";
import { isApproved } from "./integrationListing";
import { settleIfJobDies } from "./jobWatch";
import { drainQueuedMessages } from "./messageQueue";
import {
  editedRowProblem,
  MAX_MESSAGE_BYTES,
  messageByteLength,
} from "./messageLimits";
import { ownKeyFor } from "./modelKeys/sentOn";
import { resolveSendModel } from "./models";
import { companyKeyChoiceForSend } from "./workspaceModelKeys/funding";
import { companyKeyOn } from "./workspaceModelKeys/switch";
import {
  appendUserTurn,
  assertClientSendId,
  assertSendableContent,
  displayNameFromIdentity,
  findSentTurn,
  LIVE_ASSISTANT_STATUSES,
  scheduleAssistantTurn as scheduleTurn,
  verifyMentions,
} from "./turns";
import {
  attachmentValidator,
  integrationMentionValidator,
  type MessagePhase,
  questionAnswerValidator,
  sendOptionsValidator,
  skillMentionValidator,
} from "./validators";
import { mutationGeneric, queryGeneric } from "./membership/guard";
import {
  canUseThread,
  decideThreadAccess,
  isBeingDeleted,
  type ThreadCapability,
} from "./sharing/threadAccess";
import { chatIdClosedToOwner, newChatCompany } from "./sharing/chatCompany";
import { formatMessageForViewer } from "./sharing/viewer";
import { reopenTurn } from "./threadCompaction";
import { claimUploads, clientAttachments, issueUploadUrl } from "./uploads/ownership";

const TITLE_INPUT_MAX_CHARS = 250;
const TITLE_FALLBACK = "New thread";
const TITLE_FALLBACK_WORDS = 5;
const TITLE_FALLBACK_MIN_CHARS = 4;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_MESSAGES = 20;
/* recentUsage reads at most this many assistant rows per billed row it
   wants back, so a run of unbilled rows can never scan without bound. */
const USAGE_SCAN_FACTOR = 2;
/* recentUsage collects compaction line items from this many of the user's
   most recently active threads. */
const USAGE_THREAD_SCAN = 200;

const persistentTextStreaming = new PersistentTextStreaming(
  components.persistentTextStreaming,
);

function titlePromptInput(content: string) {
  const normalized = content.replace(/\s+/g, " ").trim();
  return wholeText(normalized.slice(0, TITLE_INPUT_MAX_CHARS));
}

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

type MessageHydrationCache = {
  documents: Map<string, Promise<any>>;
  storageUrls: Map<string, Promise<string | null>>;
};

function createMessageHydrationCache(): MessageHydrationCache {
  return {
    documents: new Map(),
    storageUrls: new Map(),
  };
}

function getCachedDocument(
  ctx: any,
  cache: MessageHydrationCache,
  id: string,
) {
  const pending = cache.documents.get(id);
  if (pending) return pending;

  const created = Promise.resolve(ctx.db.get(id));
  cache.documents.set(id, created);
  return created;
}

function getCachedStorageUrl(
  ctx: any,
  cache: MessageHydrationCache,
  id: string,
) {
  const pending = cache.storageUrls.get(id);
  if (pending) return pending;

  const created = Promise.resolve(ctx.storage.getUrl(id)) as Promise<
    string | null
  >;
  cache.storageUrls.set(id, created);
  return created;
}

async function formatMessage(
  ctx: any,
  message: any,
  cache: MessageHydrationCache,
) {
  return {
    id: message._id,
    role: message.role,
    content: message.role === "user" ? readableMessage(message.content) : message.content,
    createdAt: message.createdAt,
    // The lock flows send the newest updatedAt they read so the mutation can
    // refuse a transcript that changed mid-read (lockedThreads.ts).
    updatedAt: message.updatedAt,
    attachments: await hydrateAttachmentUrls(
      ctx,
      cache,
      message.attachments,
    ),
    integrations: await hydrateIntegrationMentions(
      ctx,
      cache,
      message.sealed ? undefined : message.integrations,
    ),
    skills: await hydrateSkillMentions(
      ctx,
      cache,
      message.sealed ? undefined : message.skills,
    ),
    // The body is ciphertext; the client opens it with the thread's key.
    sealed: message.sealed === true,
    // A locked chat's tab sends the history to the model itself, and says
    // which messages another person wrote.
    fromSharedChat: message.fromSharedChat,
    status: message.status,
    phases: message.phases,
    streamId: message.streamId,
    model: message.model,
    thinking: message.thinking,
    search: message.search,
    addedMemoryIds: message.addedMemoryIds,
    outputTokens: message.outputTokens,
    durationMs: message.durationMs,
    usageCost: message.usageCost,
    switched: shownSwitch(message),
  };
}

async function hydrateAttachmentUrls(
  ctx: any,
  cache: MessageHydrationCache,
  attachments: any[] | undefined,
) {
  if (!attachments) {
    return attachments;
  }

  return await Promise.all(
    attachments.map(async ({ text: _text, ...attachment }) => {
      // `text` is the extracted body of the file — a whole PDF or spreadsheet
      // read into markdown. It is model context and nothing on screen has ever
      // rendered it, but it rode down with every one of these results: a
      // transcript re-sends in full on every phase a reply lands, several
      // times a second, so one attached document could be worth megabytes a
      // minute of pure waste.
      if (!attachment.storageId) {
        return attachment;
      }

      const url = await getCachedStorageUrl(ctx, cache, attachment.storageId);
      return {
        ...attachment,
        ...(url ? { url } : {}),
      };
    }),
  );
}

// Mention chips render with the integration's store branding; look it up live
// (mention → install row → store listing) so logos never go stale in old
// messages. Uninstalled/unbranded mentions fall back to the chip's plug icon.
async function hydrateIntegrationMentions(
  ctx: any,
  cache: MessageHydrationCache,
  mentions: { serverId: string; name: string }[] | undefined,
) {
  if (!mentions) {
    return mentions;
  }

  return await Promise.all(
    mentions.map(async (mention) => {
      const server = await getCachedDocument(ctx, cache, mention.serverId);
      const row = server?.integrationId
        ? await getCachedDocument(ctx, cache, server.integrationId)
        : null;
      const listing = row && isApproved(row) ? row : null;
      return {
        ...mention,
        logoUrl: listing?.logoId
          ? await getCachedStorageUrl(ctx, cache, listing.logoId)
          : null,
        iconSvg: listing?.iconSvg,
      };
    }),
  );
}

// Skill mention chips work the same way: mention → install row → skill
// listing, hydrated live so branding never goes stale in old messages.
async function hydrateSkillMentions(
  ctx: any,
  cache: MessageHydrationCache,
  mentions: { installId: string; name: string }[] | undefined,
) {
  if (!mentions) {
    return mentions;
  }

  return await Promise.all(
    mentions.map(async (mention) => {
      const install = await getCachedDocument(ctx, cache, mention.installId);
      const row = install
        ? await getCachedDocument(ctx, cache, install.skillId)
        : null;
      const listing = row && isApproved(row) ? row : null;
      return {
        ...mention,
        logoUrl: listing?.logoId
          ? await getCachedStorageUrl(ctx, cache, listing.logoId)
          : null,
        iconSvg: listing?.iconSvg,
      };
    }),
  );
}

async function getCurrentUserId(ctx: any) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("Not authenticated");
  }
  return identity.subject;
}

// Kick off the server-driven turn for a freshly minted stream (see
// convex/turns.ts). The display name is captured here because the scheduled
// action has no ctx.auth to read it from.
async function scheduleAssistantTurn(
  ctx: any,
  { streamId, userId }: { streamId: string; userId: string },
) {
  await scheduleTurn(ctx, {
    streamId,
    userId,
    userName: await displayNameFromIdentity(ctx),
  });
}

/* Defaults to "post": every caller but listForThread and listPage writes to
   the chat or starts a turn. sharing/threadAccess.ts decides; today that is owner only. */
async function getOwnedThread(
  ctx: any,
  threadId: string,
  capability: ThreadCapability = "post",
) {
  const userId = await getCurrentUserId(ctx);
  const thread = await ctx.db.get(threadId);

  if (
    !thread ||
    isBeingDeleted(thread) ||
    !(await canUseThread(ctx, thread, userId, capability))
  ) {
    throw new Error("Thread not found");
  }

  return { thread, userId };
}

/* The plaintext paths must never touch a locked thread: a body written here
   lands in the clear, and every one of these schedules a server-side turn
   that would read the conversation. Locked threads have their own mutations
   (convex/lockedThreads.ts) where the body arrives already sealed. */
function refuseIfLocked(thread: any) {
  if (thread.lock) {
    throw new ConvexError(
      "This chat is locked. Unlock it first.",
    );
  }
}

async function getOwnedMessage(
  ctx: any,
  threadId: string,
  messageId: string,
  expectedRole?: "user" | "assistant",
) {
  await getOwnedThread(ctx, threadId);
  const message = await ctx.db.get(messageId);

  if (!message || message.threadId !== threadId) {
    throw new Error("Message not found");
  }

  if (expectedRole && message.role !== expectedRole) {
    throw new Error("Unexpected message type");
  }

  return message;
}

export const recentUsage = queryGeneric({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { limit }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const userId = identity.subject;
    const cap = Math.max(1, Math.min(limit ?? 50, 200));

    // Newest assistant rows off the index, unbilled ones skipped in
    // TypeScript. A query `.filter` would count every skipped row against
    // the scan limit with no ceiling; this walk stops at `cap` billed rows
    // or USAGE_SCAN_FACTOR x cap rows read, whichever comes first.
    const rows: any[] = [];
    let scanned = 0;
    for await (const message of ctx.db
      .query("messages")
      .withIndex("by_user_role_created_at", (q: any) =>
        q.eq("userId", userId).eq("role", "assistant"),
      )
      .order("desc")) {
      scanned += 1;
      if (
        (message.usageCost ?? 0) > 0 ||
        (message.extraUsageCost ?? 0) > 0 ||
        (message.includedUsageCost ?? 0) > 0 ||
        (message.freeUsageUnits ?? 0) > 0 ||
        message.personalUsageSource
      ) {
        rows.push(message);
        if (rows.length >= cap) break;
      }
      if (scanned >= cap * USAGE_SCAN_FACTOR) break;
    }

    const messageUsage = rows.map((m: any) => {
        const phases = (m.phases ?? []) as any[];
        let searchSources = 0;
        let thoughtMs = 0;
        for (const p of phases) {
          if (p.kind === "search" && typeof p.sources === "number") {
            searchSources += p.sources;
          } else if (p.kind === "thought" && typeof p.durationMs === "number") {
            thoughtMs += p.durationMs;
          }
        }
        // Token accounting is best-effort (absent on legacy rows) — nulls
        // let the client tell "no data" apart from a genuine zero.
        const tokens = (value: unknown) =>
          typeof value === "number" ? value : null;
        return {
          id: m._id,
          threadId: m.threadId,
          createdAt: m.createdAt,
          model: m.model ?? "Auto",
          thinking: !!m.thinking,
          search: !!m.search,
          usageCost: (m.usageCost as number | undefined) ?? 0,
          personalUsageSource: (m.personalUsageSource as "plan" | "key" | undefined) ?? null,
          includedUsageCost: tokens(m.includedUsageCost),
          freeUsageUnits: tokens(m.freeUsageUnits),
          extraUsageCost:
            typeof m.extraUsageCost === "number" ? m.extraUsageCost : 0,
          searchSources,
          thoughtMs,
          inputTokens: tokens(m.inputTokens),
          outputTokens: tokens(m.outputTokens),
          cacheReadTokens: tokens(m.cacheReadTokens),
          cacheWriteTokens: tokens(m.cacheWriteTokens),
          totalTokens: tokens(m.totalTokens),
          promptContentTokens: tokens(m.promptContentTokens),
        };
      });

    // Compaction runs right after a turn, on a thread that turn just
    // touched, so its line items live on recently active threads. Reading
    // the most recent USAGE_THREAD_SCAN of them (not the whole history)
    // covers the newest `cap` line items this view can show.
    const threads = await ctx.db
      .query("threads")
      .withIndex("by_user_updated_at", (q: any) => q.eq("userId", userId))
      .order("desc")
      .take(USAGE_THREAD_SCAN);

    const compactionUsage: {
      id: string;
      threadId: string;
      createdAt: number;
      model: string;
      thinking: boolean;
      search: boolean;
      usageCost: number;
      extraUsageCost: number;
      searchSources: number;
      thoughtMs: number;
      inputTokens: number | null;
      outputTokens: number | null;
      cacheReadTokens: number | null;
      cacheWriteTokens: number | null;
      totalTokens: number | null;
      promptContentTokens: number | null;
    }[] = [];

    for (const thread of threads) {
      const events = (thread.compactionUsage ?? []) as {
        cost: number;
        createdAt: number;
        extraCost?: number;
      }[];
      for (let i = 0; i < events.length; i += 1) {
        const event = events[i];
        if (typeof event.cost !== "number" || event.cost <= 0) continue;
        compactionUsage.push({
          id: `${thread._id}:compact:${i}`,
          threadId: thread._id,
          createdAt: event.createdAt,
          model: "Compact",
          thinking: false,
          search: false,
          usageCost: event.cost,
          extraUsageCost:
            typeof event.extraCost === "number" ? event.extraCost : 0,
          searchSources: 0,
          thoughtMs: 0,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          totalTokens: null,
          promptContentTokens: null,
        });
      }
    }

    // Legacy Memory Index runs billed token spend but weren't tied to a single
    // thread; surface those completed runs as their own "Index" line item.
    const indexRuns = await ctx.db
      .query("memoryIndexRuns")
      .withIndex("by_user_started_at", (q: any) => q.eq("userId", userId))
      .order("desc")
      .take(cap);

    const indexUsage = indexRuns
      .filter(
        (r: any) =>
          r.status === "complete" &&
          typeof r.cost === "number" &&
          r.cost > 0,
      )
      .map((r: any) => ({
        id: `${r._id}:index`,
        threadId: "",
        createdAt: r.finishedAt ?? r.startedAt,
        model: "Index",
        thinking: false,
        search: false,
        usageCost: r.cost as number,
        extraUsageCost:
          typeof r.extraCost === "number" ? r.extraCost : 0,
        searchSources: 0,
        thoughtMs: 0,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        totalTokens: null,
        promptContentTokens: null,
      }));

    return [...messageUsage, ...compactionUsage, ...indexUsage]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, cap);
  },
});

/** Messages read per page of the attachments scan. */
const ATTACHMENT_SCAN_PAGE = 100;

/**
 * A thread's attachments, newest messages first, one page of messages at a
 * time: the Files pill's list, independent of how much of the transcript
 * the thread view has loaded. Reads `by_thread_created_at` in pages of at
 * most ATTACHMENT_SCAN_PAGE messages and returns only the attachments (with
 * storage URLs, never the extracted text), so a page may be empty while
 * `isDone` is false. Sealed rows carry none (a lock scrubs them).
 */
export const listAttachmentsPage = queryGeneric({
  args: {
    threadId: v.id("threads"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { threadId, paginationOpts }) => {
    /* Asks for "post" (owner only) on purpose, not "read": this list hands
       out storage URLs. Readers see attachment names in the reader payload
       and download through the access-checked /sharing/attachment route. */
    await getOwnedThread(ctx, threadId);
    const result = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q: any) => q.eq("threadId", threadId))
      .order("desc")
      .paginate({
        ...paginationOpts,
        numItems: Math.max(1, Math.min(paginationOpts.numItems, ATTACHMENT_SCAN_PAGE)),
      });
    const cache = createMessageHydrationCache();
    const page: any[] = [];
    for (const message of result.page) {
      if (message.sealed || !message.attachments?.length) continue;
      const hydrated = (await hydrateAttachmentUrls(ctx, cache, message.attachments)) ?? [];
      for (const attachment of hydrated) {
        page.push({ ...attachment, messageId: message._id });
      }
    }
    return { ...result, page };
  },
});

/**
 * DEPRECATED: the pre-pagination transcript (`{ threadId }` in, every
 * message oldest first as an array), kept exactly as it was before
 * `listPage` so a frontend built before it keeps working: tabs left open
 * across a deploy, and Vercel Instant Rollback, which repoints the web app
 * at an older build while this Convex deployment stays live. Deliberately
 * unbounded: an old locked send or retry must see the whole history. The
 * current frontend uses `listPage`. Remove in a later release, once no
 * deployed frontend calls it.
 */
export const listForThread = queryGeneric({
  args: {
    threadId: v.id("threads"),
  },
  handler: async (ctx, { threadId }) => {
    const userId = await getCurrentUserId(ctx);
    const thread = await ctx.db.get(threadId);
    const access = await decideThreadAccess(ctx, thread, userId, "read");
    if (!access.allowed) {
      throw new Error("Thread not found");
    }

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q: any) => q.eq("threadId", threadId))
      .collect();
    // Anyone but the owner gets the reader payload: text and attachment
    // names, no storage URLs, phases or internals (sharing/viewer.ts).
    if (access.via !== "owner") {
      return messages.map((message: any) => formatMessageForViewer(message));
    }
    const hydrationCache = createMessageHydrationCache();

    return await Promise.all(
      messages.map((message: any) =>
        formatMessage(ctx, message, hydrationCache),
      ),
    );
  },
});

/**
 * Most messages one transcript page reads, whatever the client asks for
 * (the thread view asks for 100, a lock or unlock read for up to this).
 * A fixed read budget per page; a journaled reactive page keeps its range
 * (endCursor) and can grow past it as turns land inside it.
 */
export const MESSAGE_PAGE_MAX = 200;

/**
 * A thread's messages, one page at a time, NEWEST FIRST.
 *
 * The first page is the live tail the transcript opens on; older pages load
 * as the reader scrolls up (`usePaginatedQuery` on the client, which reverses
 * the concatenated pages back into reading order). Paginated so a long thread
 * never hydrates every message on open (docs/fes/convex-standard.md R1).
 */
export const listPage = queryGeneric({
  args: {
    threadId: v.id("threads"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { threadId, paginationOpts }) => {
    const userId = await getCurrentUserId(ctx);
    const thread = await ctx.db.get(threadId);
    const access = await decideThreadAccess(ctx, thread, userId, "read");
    if (!access.allowed) {
      throw new Error("Thread not found");
    }

    const result = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q: any) => q.eq("threadId", threadId))
      .order("desc")
      .paginate({
        ...paginationOpts,
        numItems: Math.max(1, Math.min(paginationOpts.numItems, MESSAGE_PAGE_MAX)),
      });
    // Anyone but the owner gets the reader payload (sharing/viewer.ts).
    if (access.via !== "owner") {
      return {
        ...result,
        page: result.page.map((message: any) => formatMessageForViewer(message)),
      };
    }
    const hydrationCache = createMessageHydrationCache();

    return {
      ...result,
      page: await Promise.all(
        result.page.map((message: any) =>
          formatMessage(ctx, message, hydrationCache),
        ),
      ),
    };
  },
});

/** Legacy name and shape: a one-use URL that records the caller as the file's
 *  uploader server side (uploads/ownership.ts). */
export const generateAttachmentUploadUrl = mutationGeneric({
  args: {},
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    return await issueUploadUrl(ctx, userId);
  },
});

export const sendUserMessage = mutationGeneric({
  args: {
    threadId: v.optional(v.id("threads")),
    content: v.string(),
    attachments: v.optional(v.array(attachmentValidator)),
    // Integrations the user @mentioned in the composer. Verified against their
    // own installs below; the stream preloads these servers' tools this turn.
    integrations: v.optional(v.array(integrationMentionValidator)),
    // Skills the user @mentioned in the composer. Verified against their own
    // installs below; the stream preloads these skills' instructions.
    skills: v.optional(v.array(skillMentionValidator)),
    options: v.optional(sendOptionsValidator),
    // Start (or continue) an incognito thread: nothing here is meant to outlive
    // the session. We skip the title model entirely (the thread is hidden, so a
    // title would just be wasted spend) and flag the thread so the inference
    // path skips memory + compaction and the listing query hides it.
    incognito: v.optional(v.boolean()),
    // Run a NEW chat as this agent (convex/agents.ts). Existing chats switch
    // agents through agents.setThreadAgent instead.
    agentId: v.optional(v.string()),
    /** The tab's own id for this send, new on every call. A repeat of the
     *  same call (the Convex client re-sending it after a dropped
     *  connection) returns the first send's ids and writes nothing. A
     *  second press is a second call with its own id; the composer's
     *  `sending` flag stops that one. Optional: older tabs send none and
     *  behave as before. */
    clientSendId: v.optional(v.string()),
    /** The person wrote this in the message box (messages.typed). False for
     *  the answers to a form, and left out by older tabs. */
    typed: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    {
      threadId,
      content,
      attachments: sentAttachments,
      integrations,
      skills,
      options,
      incognito,
      agentId,
      clientSendId,
      typed,
    },
  ) => {
    const userId = await getCurrentUserId(ctx);
    // A file is its storage id only; a client url or data is never kept.
    const attachments = clientAttachments(sentAttachments);
    assertClientSendId(clientSendId);
    if (clientSendId) {
      const sent = await findSentTurn(ctx, userId, clientSendId, Date.now());
      if (sent && (!threadId || sent.userRow.threadId === threadId)) {
        if (!sent.reply?.streamId) {
          throw new ConvexError("This message was already sent.");
        }
        return {
          threadId: sent.userRow.threadId,
          userMessageId: sent.userRow._id,
          assistantId: sent.reply._id,
          streamId: sent.reply.streamId as StreamId,
        };
      }
    }
    assertSendableContent(content, attachments);
    // Every attached file must be the caller's own upload (uploads/ownership.ts).
    await claimUploads(ctx, userId, (attachments ?? []).map((a) => a.storageId));
    const now = Date.now();
    const agent =
      !threadId && agentId
        ? await requireAgentForUser(ctx, userId, agentId)
        : null;

    // Ownership-checked and name-snapshotted — the client's labels are
    // never trusted (see convex/turns.ts).
    const { mentions, skillMentions } = await verifyMentions(
      ctx,
      userId,
      integrations,
      skills,
    );

    const recentMessages = await ctx.db
      .query("messages")
      .withIndex("by_user_role_created_at", (q: any) =>
        q
          .eq("userId", userId)
          .eq("role", "user")
          .gte("createdAt", now - RATE_LIMIT_WINDOW_MS),
      )
      .take(RATE_LIMIT_MAX_MESSAGES + 1);
    if (recentMessages.length >= RATE_LIMIT_MAX_MESSAGES) {
      throw new ConvexError(
        "You're sending messages too quickly. Please wait a moment and try again.",
      );
    }

    // Tier keys pass through; catalog slugs only while that model is live —
    // a stale pick (deleted/disabled model) quietly rides as Auto, so a send
    // can never fail over catalog state.
    const model = await resolveSendModel(ctx.db, options?.model);

    let resolvedThreadId = threadId;
    let appRecordThreadId: Id<"threads"> | undefined;
    let scheduleTitleFor: string | null = null;
    if (!resolvedThreadId) {
      if (incognito) {
        // No generated title: the thread is hidden and short-lived.
        resolvedThreadId = await ctx.db.insert("threads", {
          userId,
          title: "Incognito chat",
          titleStatus: "ready",
          createdAt: now,
          updatedAt: now,
          model,
          incognito: true,
          ...(agent ? { agentId: agent.key } : {}),
        });
      } else {
        scheduleTitleFor = titlePromptInput(content);
        resolvedThreadId = await ctx.db.insert("threads", {
          userId,
          title: fallbackTitleFromPrompt(scheduleTitleFor),
          titleStatus: "generating",
          createdAt: now,
          updatedAt: now,
          model,
          ...(agent ? { agentId: agent.key } : {}),
          ...(await newChatCompany(ctx, userId)),
        });
      }
    } else {
      const { thread } = await getOwnedThread(ctx, resolvedThreadId);
      refuseIfLocked(thread);
      appRecordThreadId = recordPageOf(thread);
      await ctx.db.patch(resolvedThreadId, {
        updatedAt: now,
        model,
      });
    }

    // The rows and the scheduled turn — shared with the message queue, so a
    // message that waited its turn starts exactly like one that didn't.
    const { userMessageId, assistantId, streamId } = await appendUserTurn(
      ctx,
      {
        threadId: resolvedThreadId,
        userId,
        content,
        attachments,
        mentions,
        skillMentions,
        options,
        model,
        userName: await displayNameFromIdentity(ctx),
        now,
        appRecordThreadId,
        sentAs: { clientSendId, typed },
        ownKey: await ownKeyFor(ctx, userId, model),
        companyKey: await companyKeyChoiceForSend(ctx, userId),
      },
    );

    if (scheduleTitleFor !== null) {
      const job = await ctx.scheduler.runAfter(0, internal.replyJobs.generateThreadTitle, {
        threadId: resolvedThreadId,
        prompt: scheduleTitleFor,
      });
      await settleIfJobDies(ctx, job, internal.inference.finishTitleRegeneration, {
        threadId: resolvedThreadId,
      });
    }

    // Funnel step 3: the first message this account ever sent. Scheduled rather
    // than awaited inline so the milestone read never sits between the user
    // pressing enter and the turn starting; convex/funnel.ts makes sure it can
    // only ever count once, however many sends land here.
    await ctx.scheduler.runAfter(0, internal.funnel.reachMilestone, {
      userId,
      milestone: "first_chat" as const,
      properties: { model, incognito: incognito === true },
    });

    return {
      threadId: resolvedThreadId,
      userMessageId,
      assistantId,
      streamId,
    };
  },
});

export const getStreamBody = queryGeneric({
  args: {
    streamId: StreamIdValidator,
  },
  handler: async (ctx, { streamId }) => {
    const userId = await getCurrentUserId(ctx);
    const message = await ctx.db
      .query("messages")
      .withIndex("by_stream_id", (q: any) => q.eq("streamId", streamId))
      .first();

    if (!message || message.userId !== userId || (await chatIdClosedToOwner(ctx, message.threadId, userId))) {
      throw new Error("Stream not found");
    }
    // A sealed reply reads only from its row.
    if (message.sealed) return { text: "", status: "done" as const };

    return await persistentTextStreaming.getStreamBody(
      ctx,
      streamId as StreamId,
    );
  },
});

export const updateUserMessage = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    messageId: v.id("messages"),
    content: v.string(),
    /** What the new words tag, checked as a send's are. Left out by older
     *  tabs, and by a tab that hasn't loaded them: the saved tags stay. */
    integrations: v.optional(v.array(integrationMentionValidator)),
    skills: v.optional(v.array(skillMentionValidator)),
  },
  handler: async (ctx, { threadId, messageId, content, integrations, skills }) => {
    const now = Date.now();
    const { thread, userId } = await getOwnedThread(ctx, threadId);
    refuseIfLocked(thread);
    const edited = await getOwnedMessage(ctx, threadId, messageId, "user");
    const { mentions, skillMentions } = await verifyMentions(ctx, userId, integrations, skills);
    const changes = {
      content,
      ...(integrations ? { integrations: mentions } : {}),
      ...(skills ? { skills: skillMentions } : {}),
      updatedAt: now,
    };
    // The whole row as it will be saved, held to the send limit if it grows.
    const tooBig = editedRowProblem(edited, { ...edited, ...changes });
    if (tooBig) throw new ConvexError(tooBig);

    await ctx.db.patch(messageId, { ...changes, fromSharedChat: undefined });
    // Editing an approval's continuation message voids that approval if it
    // hasn't run yet: the redone reply asks again (agentApprovals.ts).
    if (edited.approvalContinuation) {
      await voidUnusedContinuation(ctx, threadId, {
        approvalId: edited.approvalContinuation,
      });
    }

    // An incognito chat keeps its fixed name; no model reads it to pick one.
    if (thread.incognito) return null;

    // Only the thread's first user message matters here, so walk the index
    // from the start and stop at it instead of reading the whole thread.
    let firstUserMessage: any = null;
    for await (const message of ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q: any) => q.eq("threadId", threadId))) {
      if (message.role === "user") {
        firstUserMessage = message;
        break;
      }
    }
    if (firstUserMessage?._id === messageId) {
      const titlePrompt = titlePromptInput(content);
      await ctx.db.patch(threadId, {
        title: fallbackTitleFromPrompt(titlePrompt),
        titleStatus: "generating",
        updatedAt: now,
      });
      const job = await ctx.scheduler.runAfter(0, internal.replyJobs.generateThreadTitle, {
        threadId,
        prompt: titlePrompt,
      });
      await settleIfJobDies(ctx, job, internal.inference.finishTitleRegeneration, { threadId });
    }

    return null;
  },
});

export const prepareAssistantRetryFromUser = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    userMessageId: v.id("messages"),
  },
  handler: async (ctx, { threadId, userMessageId }) => {
    const { thread, userId } = await getOwnedThread(ctx, threadId);
    refuseIfLocked(thread);
    const userMessage = await getOwnedMessage(
      ctx,
      threadId,
      userMessageId,
      "user",
    );

    // The first assistant row after this user message, read from the index
    // starting at the user message's timestamp instead of loading the whole
    // thread. Rows sharing that timestamp (a send inserts the user row and
    // its assistant placeholder in one mutation) sort by creation time, so
    // skip until the user message itself has gone past.
    let existingAssistant: any = null;
    let pastUser = false;
    for await (const message of ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q: any) =>
        q.eq("threadId", threadId).gte("createdAt", userMessage.createdAt),
      )) {
      if (!pastUser) {
        pastUser = message._id === userMessageId;
        continue;
      }
      if (message.role === "assistant") {
        existingAssistant = message;
        break;
      }
    }

    const now = Date.now();
    const billingWorkspaceId = await billingWorkspaceAtSend(ctx, userId);
    await reopenTurn(ctx, thread, userMessage);

    // A retried continuation reply can't spend the approval its first run
    // didn't use: it is voided, and the new reply asks again. So is one the
    // replaced reply asked for: its card goes with that reply.
    await voidUnusedContinuation(ctx, threadId, {
      approvalId: userMessage.approvalContinuation,
      streamId: existingAssistant?.streamId,
      assistantId: existingAssistant?._id,
    });

    if (existingAssistant) {
      const streamId = await persistentTextStreaming.createStream(ctx);
      const sent = asSent(existingAssistant);
      await ctx.db.patch(existingAssistant._id, {
        content: "",
        status: "streaming",
        phases: [],
        // Generated images from the previous run must not linger under the
        // fresh skeleton — the retry attaches its own.
        attachments: [],
        streamId,
        billingWorkspaceId,
        appRecordThreadId: userMessage.appRecordThreadId,
        model: sent.model ?? "Auto",
        ownKey: sent.ownKey,
        companyKey: sent.companyKey,
        switched: undefined,
        thinking: existingAssistant.thinking ?? false,
        search: existingAssistant.search ?? false,
        usageCost: 0,
        ...resetUsageFunding,
        addedMemoryIds: [],
        fromSharedChat: undefined,
        heartbeatAt: now,
        updatedAt: now,
      });

      await scheduleAssistantTurn(ctx, {
        streamId,
        userId: existingAssistant.userId,
      });

      return { assistantId: existingAssistant._id, streamId };
    }

    const streamId = await persistentTextStreaming.createStream(ctx);
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: userMessage.userId,
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      status: "streaming",
      phases: [],
      streamId,
      billingWorkspaceId,
      appRecordThreadId: userMessage.appRecordThreadId,
      model: "Auto",
      thinking: false,
      search: false,
      ...(userMessage.companyKey === undefined ? {} : { companyKey: userMessage.companyKey }),
    });

    await ctx.db.patch(threadId, {
      updatedAt: now,
    });

    await scheduleAssistantTurn(ctx, {
      streamId,
      userId: userMessage.userId,
    });

    return { assistantId, streamId };
  },
});

export const resetAssistantMessage = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    messageId: v.id("messages"),
    /** "Use FES AI for this chat": run a failed reply again on FES AI's own
     *  model. "Fast" is the free plan's. It can name nothing else, so this never
     *  moves a reply onto someone's plan or key. */
    onDefaultModel: v.optional(v.union(v.literal("Auto"), v.literal("Fast"))),
  },
  handler: async (ctx, { threadId, messageId, onDefaultModel }) => {
    const now = Date.now();
    const { thread, userId } = await getOwnedThread(ctx, threadId);
    refuseIfLocked(thread);
    const message = await getOwnedMessage(ctx, threadId, messageId, "assistant");
    // Already running (a second click on Retry before the first one's
    // status reached the screen, or another tab): hand back the live turn.
    // A second reset would mint another stream and schedule a second,
    // separately billed turn over the same row.
    if (message.status && LIVE_ASSISTANT_STATUSES.has(message.status)) {
      return { assistantId: messageId, streamId: message.streamId };
    }
    // Only a failed reply moves, so a late second press sends nothing again.
    if (onDefaultModel && message.status !== "error") {
      return { assistantId: messageId, streamId: message.streamId };
    }
    await reopenTurn(ctx, thread, message);
    // Redoing a reply voids an approval it didn't use yet, and one it asked
    // for that hasn't run: its card goes with the old reply.
    await voidUnusedContinuation(ctx, threadId, {
      streamId: message.streamId,
      assistantId: messageId,
    });
    const streamId = await persistentTextStreaming.createStream(ctx);
    const sent = asSent(message);

    await ctx.db.patch(messageId, {
      content: "",
      status: "streaming",
      phases: [],
      // Clear any generated images from the previous run so the fresh
      // skeleton doesn't sit above a stale picture.
      attachments: [],
      streamId,
      billingWorkspaceId: await billingWorkspaceAtSend(ctx, userId),
      model: onDefaultModel ?? sent.model ?? "Auto",
      // The free plan's model never thinks.
      thinking: onDefaultModel === "Fast" ? false : (message.thinking ?? false),
      search: message.search ?? false,
      ownKey: onDefaultModel ? undefined : sent.ownKey,
      companyKey: sent.companyKey,
      switched: undefined,
      // Null only while the switch is on, or when this reply already carries
      // the field. Writing it onto a row that never had it would block a
      // revert of the release.
      ...(onDefaultModel && (companyKeyOn() || message.companyKey !== undefined)
        ? { companyKey: null }
        : {}),
      usageCost: 0,
      ...resetUsageFunding,
      addedMemoryIds: [],
      fromSharedChat: undefined,
      heartbeatAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(threadId, {
      updatedAt: now,
      ...(onDefaultModel ? { model: onDefaultModel } : {}),
    });

    await scheduleAssistantTurn(ctx, { streamId, userId: message.userId });

    return { assistantId: messageId, streamId };
  },
});

// Records the user's form answers onto the message's `question` phase (the
// newest unanswered one), so the card can render what was chosen and the
// composer knows not to offer the form again. The serialized answers are sent
// separately as an ordinary user message — this only settles the widget.
export const answerQuestionPhase = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    messageId: v.id("messages"),
    answers: v.array(questionAnswerValidator),
  },
  handler: async (ctx, { threadId, messageId, answers }) => {
    const message = await getOwnedMessage(ctx, threadId, messageId, "assistant");

    const phases = [...(message.phases ?? [])];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "question" && !phase.pending && !phase.answered) {
        phases[i] = { ...phase, answers, answered: true };
        await ctx.db.patch(messageId, {
          phases,
          updatedAt: Date.now(),
        });
        return null;
      }
    }

    throw new Error("There's no open question on this message to answer.");
  },
});

const isUnpaintedPicture = (phase: MessagePhase) =>
  phase.kind === "image" && phase.pending === true;

/**
 * Stop a running reply: the one thing a client writes to an assistant row.
 * Every web bundle since the fork sends exactly {threadId, messageId,
 * content, status: "stopped"} (stopAssistant in apps/v2/lib/messages.ts),
 * and streamId since Stop began naming the run it was pressed on; the
 * retired legacy app sent the same without content. Phases (image phases
 * name stored files) and every other status are server-owned, so the
 * validator refuses them outright rather than accepting and filtering.
 *
 * This write is the end of the reply. The turn behind it runs on for a
 * moment, and everything it still tries to save is refused
 * (inference/replyAttempt.ts).
 */
export const updateAssistantMessage = mutationGeneric({
  args: {
    threadId: v.id("threads"),
    messageId: v.id("messages"),
    /** The run Stop was pressed on. */
    streamId: v.optional(v.string()),
    /** The text the tab had painted when Stop was pressed. Left out by a tab
     *  that hadn't loaded the reply yet. */
    content: v.optional(v.string()),
    status: v.literal("stopped"),
  },
  handler: async (ctx, args) => {
    const { threadId, messageId, streamId, status } = args;
    const now = Date.now();

    // A locked reply is written only through lockedThreads.ts (sealed, and
    // checked against its attempt). No client calls this for a locked chat.
    const { thread } = await getOwnedThread(ctx, threadId);
    refuseIfLocked(thread);
    const message = await getOwnedMessage(ctx, threadId, messageId, "assistant");

    // Stop that lands after the reply already settled (the click raced the
    // finish): the client's frozen text can be shorter than what the server
    // finished with, so applying it would cut the end off a complete reply.
    // Nothing is running to stop; leave the row alone.
    if (!(message.status && LIVE_ASSISTANT_STATUSES.has(message.status))) {
      return null;
    }
    // Another tab has pressed Try again since: this Stop, and the text that
    // came with it, belong to the run before.
    // A run the reply moved off when its plan or key ran out is still this one.
    const movedOn = isMovedRun(message, streamId);
    if (!movedOn && !isCurrentAttempt(message, streamId)) return null;

    let { content } = args;
    if (content !== undefined && messageByteLength(content) > MAX_MESSAGE_BYTES) {
      throw new ConvexError("This reply is too long to save. Reload FES AI to see it.");
    }
    // A tab that hadn't loaded the reply can't say what had been shown, and
    // neither can one from before Stop named its run (it may have been
    // retyping the reply from the top). Keep everything streamed so far.
    if (message.streamId && (content === undefined || streamId === undefined || movedOn)) {
      const streamed = await persistentTextStreaming.getStreamBody(ctx, message.streamId as StreamId);
      if (streamed.text.length > (content ?? "").length) content = streamed.text;
    }

    await ctx.db.patch(messageId, {
      status,
      updatedAt: now,
      ...(content !== undefined ? { content } : {}),
      // The turn settles its own cards as it winds down. A picture is painted
      // by a job that outlives the turn, so its empty card comes off here.
      ...(message.phases?.some(isUnpaintedPicture)
        ? { phases: message.phases.filter((phase: MessagePhase) => !isUnpaintedPicture(phase)) }
        : {}),
    });
    // An approved action this run hadn't started yet doesn't run, and neither
    // does one this reply asked for that was waiting for it to end.
    await voidUnusedContinuation(ctx, threadId, { streamId: message.streamId, assistantId: messageId });
    await ctx.db.patch(threadId, {
      updatedAt: now,
    });

    // Stop is a settle too: whatever was queued behind this reply goes now.
    await drainQueuedMessages(ctx, threadId);

    return null;
  },
});
