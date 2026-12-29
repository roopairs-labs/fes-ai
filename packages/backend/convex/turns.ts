import { ConvexError, type Infer } from "convex/values";
import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { billingWorkspaceAtSend } from "./billing/workspace";
import { markWork } from "./hostApps/work";
import type { DirectProvider } from "./inference/directNames";
import { isApproved } from "./integrationListing";
import { profileFor } from "./membership/guard";
import type { CompanyKeyFunding } from "./workspaceModelKeys/tables";
import {
  ATTACHMENTS_TOO_LONG_ERROR,
  EMPTY_MESSAGE_ERROR,
  MAX_MESSAGE_BYTES,
  MESSAGE_TOO_LONG_ERROR,
  messageByteLength,
  messageRowBytes,
  newMessageRowProblem,
} from "./messageLimits";
import { recordFileThreads } from "./uploads/ownership";
import type {
  attachmentValidator,
  integrationMentionValidator,
  sendOptionsValidator,
  skillMentionValidator,
} from "./validators";

/* Starting a reply, and asking whether one is in flight.

   Two callers write a user turn: sendUserMessage (the composer) and the
   message queue (a turn that waited its turn). They share the writes here
   so a queued message starts its reply exactly the way a typed one does —
   same rows, same stream, same scheduled action. */

const persistentTextStreaming = new PersistentTextStreaming(
  components.persistentTextStreaming,
);

export type IntegrationMention = Infer<typeof integrationMentionValidator>;
export type SkillMention = Infer<typeof skillMentionValidator>;
export type SendOptions = Infer<typeof sendOptionsValidator>;
export type SendAttachment = Infer<typeof attachmentValidator>;

const RUNNING_STATUSES = new Set(["thinking", "searching", "streaming"]);

/** Assistant statuses that mean a reply is still being written. */
export const LIVE_ASSISTANT_STATUSES: ReadonlySet<string> = RUNNING_STATUSES;

/* The body limits live in messageLimits.ts, shared with the composer. Over
   the byte limit a send used to fail with an opaque storage error the user
   could retry forever. */
export { ATTACHMENTS_TOO_LONG_ERROR, EMPTY_MESSAGE_ERROR, MAX_MESSAGE_BYTES, MESSAGE_TOO_LONG_ERROR };

/**
 * Refuse a send that has nothing in it, or more than a message row can
 * hold. The composer already blocks both; this is the server's own check
 * for a hand-made or stale request. Errors are plain strings the client
 * shows as is.
 */
export function assertSendableContent(
  content: string,
  attachments: readonly unknown[] | undefined,
): void {
  if (content.trim().length === 0 && (attachments?.length ?? 0) === 0) {
    throw new ConvexError(EMPTY_MESSAGE_ERROR);
  }
  if (messageByteLength(content) > MAX_MESSAGE_BYTES) {
    throw new ConvexError(MESSAGE_TOO_LONG_ERROR);
  }
  // The text read from text files and documents rides in the same row.
  // A quick check before any work; appendUserTurn checks the whole row.
  if (messageRowBytes({ content, attachments }) > MAX_MESSAGE_BYTES) {
    throw new ConvexError(ATTACHMENTS_TOO_LONG_ERROR);
  }
}

/** True while the thread's newest assistant turn is still being written. */
export async function isThreadRunning(
  ctx: QueryCtx | MutationCtx,
  threadId: Id<"threads">,
): Promise<boolean> {
  const latest = await latestAssistantMessage(ctx, threadId);
  return latest !== null && RUNNING_STATUSES.has(latest.status ?? "");
}

export async function latestAssistantMessage(
  ctx: QueryCtx | MutationCtx,
  threadId: Id<"threads">,
): Promise<Doc<"messages"> | null> {
  return await ctx.db
    .query("messages")
    .withIndex("by_thread_role", (q) =>
      q.eq("threadId", threadId).eq("role", "assistant"),
    )
    .order("desc")
    .first();
}

// Keep only mentions of servers and skills the caller actually owns and has
// enabled, and snapshot each row's current name — never trust the client's
// label. A mention of something uninstalled mid-send just drops out quietly.
export async function verifyMentions(
  ctx: MutationCtx,
  userId: string,
  integrations: IntegrationMention[] | undefined,
  skills: SkillMention[] | undefined,
): Promise<{
  mentions: IntegrationMention[] | undefined;
  skillMentions: SkillMention[] | undefined;
}> {
  let mentions: IntegrationMention[] | undefined;
  if (integrations && integrations.length > 0) {
    const verified: IntegrationMention[] = [];
    const seen = new Set<string>();
    for (const mention of integrations) {
      if (seen.has(mention.serverId)) continue;
      seen.add(mention.serverId);
      const server = await ctx.db.get(mention.serverId);
      if (!server || server.userId !== userId || !server.enabled) continue;
      verified.push({ serverId: mention.serverId, name: server.name });
    }
    if (verified.length > 0) mentions = verified;
  }

  let skillMentions: SkillMention[] | undefined;
  if (skills && skills.length > 0) {
    const verified: SkillMention[] = [];
    const seen = new Set<string>();
    for (const mention of skills) {
      if (seen.has(mention.installId)) continue;
      seen.add(mention.installId);
      const install = await ctx.db.get(mention.installId);
      if (!install || install.userId !== userId || !install.enabled) continue;
      const listing = await ctx.db.get(install.skillId);
      if (!listing || !isApproved(listing)) continue;
      verified.push({ installId: mention.installId, name: listing.name });
    }
    if (verified.length > 0) skillMentions = verified;
  }

  return { mentions, skillMentions };
}

/** The sender's display name for the prompt. Read while there is an
 *  identity to read it from — a scheduled action has none. */
/**
 * The caller's display name. Clerk's plain Convex session token has no name
 * claims, so this reads the webhook-mirrored clerkUsers name first, then the
 * caller's seat (membership/guard.ts profileFor). Token claims are never read.
 */
export async function displayNameFromIdentity(
  ctx: MutationCtx,
): Promise<string | undefined> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return undefined;
  const name = (await profileFor(ctx, identity)).name?.trim();
  return name ? name : undefined;
}

// Kick off the server-driven turn for a freshly minted stream. Generation
// runs in a scheduled action from here on (W-134) — the sender's tab merely
// watches the reactive stream query — so a turn survives whatever happens to
// the tab that asked for it.
export async function scheduleAssistantTurn(
  ctx: MutationCtx,
  {
    streamId,
    userId,
    userName,
    from,
  }: {
    streamId: string;
    userId: string;
    userName?: string;
    /** The queued message or the approval this reply comes from. */
    from?: string;
  },
) {
  await markWork(ctx, streamId, from);
  await ctx.scheduler.runAfter(0, internal.replyJobs.runAssistantTurn, {
    streamId,
    userId,
    ...(userName !== undefined ? { userName } : {}),
  });
}

/** The user message row appendUserTurn writes, built in one place so its
 *  size can be checked (newMessageRowProblem, copiedRowFits) exactly as
 *  it will be stored. */
export function userMessageRow({
  threadId,
  userId,
  content,
  attachments,
  mentions,
  skillMentions,
  now,
  approvalId,
  appRecordThreadId,
  sentAs,
  companyKey,
}: {
  threadId: Id<"threads">;
  userId: string;
  content: string;
  attachments: SendAttachment[] | undefined;
  mentions: IntegrationMention[] | undefined;
  skillMentions: SkillMention[] | undefined;
  now: number;
  approvalId?: Id<"agentApprovals">;
  appRecordThreadId?: Id<"threads">;
  /** What the sending tab said about this send. */
  sentAs?: SentAs;
  /** The company key this reply was sent to run on, or null for none. */
  companyKey?: CompanyKeyFunding;
}) {
  return {
    threadId,
    userId,
    role: "user" as const,
    content,
    createdAt: now,
    updatedAt: now,
    attachments,
    ...(mentions ? { integrations: mentions } : {}),
    ...(skillMentions ? { skills: skillMentions } : {}),
    ...(approvalId ? { approvalContinuation: approvalId } : {}),
    ...(appRecordThreadId ? { appRecordThreadId } : {}),
    ...sentAsFields(sentAs),
    ...(companyKey === undefined ? {} : { companyKey }),
  };
}

/* ---- send idempotency ------------------------------------------------ */

/** A send's own id from the tab (optional: older tabs send none), the queued
 *  row it came through, if any, and whether the person wrote it in the
 *  message box (messages.typed). */
export type SentAs = {
  clientSendId?: string;
  queuedFrom?: Id<"queuedMessages">;
  typed?: boolean;
};

/** How long a repeated send id still finds the first send. */
export const CLIENT_SEND_WINDOW_MS = 10 * 60_000;
/** At most this many of the sender's recent user rows are read to find it:
 *  a bounded read on an existing index, no new one. */
export const CLIENT_SEND_SCAN = 50;
const CLIENT_SEND_ID_MAX = 64;

export function sentAsFields({ clientSendId, queuedFrom, typed }: SentAs = {}) {
  return {
    ...(clientSendId ? { clientSendId, ...(queuedFrom ? { queuedFrom } : {}) } : {}),
    ...(typed === undefined ? {} : { typed }),
  };
}

/** Refuse a malformed id up front (the tab makes a UUID). */
export function assertClientSendId(clientSendId: string | undefined) {
  if (
    clientSendId !== undefined &&
    (clientSendId.length === 0 || clientSendId.length > CLIENT_SEND_ID_MAX)
  ) {
    throw new ConvexError("This page is out of date. Reload FES AI and send again.");
  }
}

/**
 * The turn an earlier call with this send id already wrote, for this user,
 * within the window: its user row and the reply that followed it. Reads at
 * most CLIENT_SEND_SCAN of the user's recent rows (by_user_role_created_at)
 * and at most as many rows from the hit on (by_thread_created_at).
 */
export async function findSentTurn(
  ctx: MutationCtx,
  userId: string,
  clientSendId: string,
  now: number,
): Promise<{
  userRow: Doc<"messages">;
  reply: Doc<"messages"> | null;
} | null> {
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_user_role_created_at", (q) =>
      q
        .eq("userId", userId)
        .eq("role", "user")
        .gte("createdAt", now - CLIENT_SEND_WINDOW_MS),
    )
    .order("desc")
    .take(CLIENT_SEND_SCAN);
  const userRow = recent.find((row) => row.clientSendId === clientSendId);
  if (!userRow) return null;
  // Its reply: the assistant row after this user row that carries the same
  // id (appendUserTurn stamps both). Two sends in the same ms interleave
  // (A user, B user, A reply, B reply), so the first assistant row is not
  // enough. Walk from the user row's timestamp, past the user row by id
  // (rows sharing a timestamp sort by creation time). A reply written
  // before replies were stamped has no id: then the first assistant row
  // after the user row, as prepareAssistantRetryFromUser finds it.
  let matched: Doc<"messages"> | null = null;
  let unstamped: Doc<"messages"> | null = null;
  let firstAssistantSeen = false;
  let pastUser = false;
  let read = 0;
  for await (const row of ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) =>
      q.eq("threadId", userRow.threadId).gte("createdAt", userRow.createdAt),
    )) {
    read += 1;
    if (read > CLIENT_SEND_SCAN) break;
    if (!pastUser) {
      pastUser = row._id === userRow._id;
      continue;
    }
    if (row.role !== "assistant") continue;
    if (row.clientSendId === clientSendId) {
      matched = row;
      break;
    }
    if (!firstAssistantSeen && row.clientSendId === undefined) unstamped = row;
    firstAssistantSeen = true;
  }
  return { userRow, reply: matched ?? unstamped };
}

/**
 * Write a user turn into a thread that already exists and start its reply:
 * the user row, an empty assistant row on a fresh stream, and the scheduled
 * action. The caller has already checked ownership and the lock, resolved
 * the model, and touched the thread's `updatedAt`.
 */
export async function appendUserTurn(
  ctx: MutationCtx,
  {
    threadId,
    userId,
    content,
    attachments,
    mentions,
    skillMentions,
    options,
    model,
    userName,
    now,
    approvalId,
    appRecordThreadId,
    copied = false,
    sentAs,
    queuedBillingWorkspace,
    ownKey,
    companyKey,
  }: {
    threadId: Id<"threads">;
    userId: string;
    content: string;
    attachments: SendAttachment[] | undefined;
    mentions: IntegrationMention[] | undefined;
    skillMentions: SkillMention[] | undefined;
    options: SendOptions | undefined;
    model: string;
    userName: string | undefined;
    now: number;
    /** Set when this turn continues an approved agent action. */
    approvalId?: Id<"agentApprovals">;
    appRecordThreadId?: Id<"threads">;
    /** True when the row comes from an existing one (a queued turn) whose
     *  size the caller already checked. */
    copied?: boolean;
    /** What the sending tab said about this send. */
    sentAs?: SentAs;
    queuedBillingWorkspace?: { workspaceId: Id<"workspaces"> | undefined };
    /** Whose saved key the reply is for (modelKeys/sentOn.ts). */
    ownKey?: DirectProvider | null;
    /** The company key this reply was sent to run on, or null for none. */
    companyKey?: CompanyKeyFunding;
  },
) {
  const row = userMessageRow({
    threadId, userId, content, attachments, mentions, skillMentions, now, approvalId, appRecordThreadId, sentAs, companyKey,
  });
  // The whole row, before anything is written. A queued turn being sent
  // was checked by its drain instead (copiedRowFits): it was held to the
  // send limit when queued, so only the document limit applies now.
  if (!copied) {
    const problem = newMessageRowProblem(row);
    if (problem) throw new ConvexError(problem);
  }
  const status = options?.thinking ? "thinking" : "streaming";
  const streamId = await persistentTextStreaming.createStream(ctx);
  const billingWorkspaceId = queuedBillingWorkspace
    ? queuedBillingWorkspace.workspaceId
    : await billingWorkspaceAtSend(ctx, userId);

  const userMessageId = await ctx.db.insert("messages", row);
  // A lock or purge elsewhere must see this chat holds these files.
  await recordFileThreads(
    ctx,
    threadId,
    (attachments ?? []).map((attachment) => attachment.storageId),
  );

  const assistantId = await ctx.db.insert("messages", {
    threadId,
    userId,
    role: "assistant",
    content: "",
    createdAt: now + 1,
    updatedAt: now + 1,
    status,
    // Starts the watchdog's clock (streamWatchdog.ts); the turn keeps it going.
    heartbeatAt: now,
    phases: [],
    streamId,
    billingWorkspaceId,
    model,
    thinking: options?.thinking ?? false,
    search: options?.search ?? false,
    ...(ownKey === undefined ? {} : { ownKey }),
    ...(appRecordThreadId ? { appRecordThreadId } : {}),
    // The reply carries its send's id too: findSentTurn matches on it,
    // since two sends in the same ms interleave their rows (user rows at
    // `now`, replies at `now + 1`).
    ...(sentAs?.clientSendId ? { clientSendId: sentAs.clientSendId } : {}),
    ...(companyKey === undefined ? {} : { companyKey }),
  });

  await scheduleAssistantTurn(ctx, { streamId, userId, userName, from: approvalId ?? sentAs?.queuedFrom });

  return { userMessageId, assistantId, streamId };
}
