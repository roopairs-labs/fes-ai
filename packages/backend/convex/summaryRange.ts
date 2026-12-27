import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { messageContentForModel } from "./inference/attachments";
import {
  type ChatMessage,
  estimateTokens,
  hasReadOver,
  holdAtLeast,
  MAX_BYTES_READ,
  startOf,
} from "./inference/chatHistory";
import { lastFailedAt } from "./threadCompaction";
import { LIVE_ASSISTANT_STATUSES } from "./turns";

/* Which messages a summary covers (compaction.ts). Later turns read the summary
   and then only what comes after it, so a message it skips is gone for the
   model. */

/** What one summary reads, in tokens. Its model takes a million
 *  (openrouter.ai, December 2026), and this count is an estimate. */
const SUMMARY_TOKENS = 600_000;
/** How much of each attached file a summary reads. */
const FILE_START_TOKENS = 4_000;
const FILE_CUT = "\n\n...[cut here: only the start of this file is given]";
/** How much a turn has to leave out before that part gets a summary. */
const LEFT_OUT_TOKENS = 20_000;

/**
 * The messages a summary can cover. A reply still being written isn't on its
 * row yet, so its turn stays out: a summary up to it would hide the finished
 * reply from every later turn.
 */
function settledTurns<Message extends ChatMessage>(messages: Message[]) {
  const live = messages.findIndex((message) =>
    LIVE_ASSISTANT_STATUSES.has(message.status ?? ""),
  );
  if (live === -1) return messages;
  const lastReply = messages
    .slice(0, live)
    .findLastIndex((message) => message.role === "assistant");
  return messages.slice(0, lastReply + 1);
}

/**
 * The same, when `next` comes after them: up to the last reply with a later
 * question after it. The next turns go on from that reply's time, so anything
 * else written at that very moment would be lost.
 */
function upToReply<Message extends ChatMessage>(messages: Message[], next: ChatMessage) {
  const settled = settledTurns(messages);
  const lastReply = settled.findLastIndex((message, index) => {
    const after = messages[index + 1] ?? next;
    return message.role === "assistant" && after.role === "user" && after.createdAt > message.createdAt;
  });
  return settled.slice(0, lastReply + 1);
}

/** What a message says, with its files' names and how each one starts. */
function withFiles({ role, content, attachments }: Doc<"messages">): string {
  const files = attachments?.map(({ name, size, type, text, skippedReason }) => {
    if (skippedReason || !text) return { name, size, type, skippedReason: skippedReason ?? "Only its name is given here." };
    const start = startOf(text, FILE_START_TOKENS);
    return { name, size, type, text: start === text ? text : start + FILE_CUT };
  });
  const parts = messageContentForModel({ role, content, attachments: files });
  if (typeof parts === "string") return parts;
  return parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
}

/**
 * The messages of one summary, oldest first: those after the last summary, up
 * to `until` and to what one run can take.
 */
export async function readForSummary(
  ctx: QueryCtx,
  { threadId, after, until = Infinity }: { threadId: Id<"threads">; after: number; until?: number },
): Promise<Doc<"messages">[]> {
  const oldestFirst = ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId).gt("createdAt", after));
  const messages: Doc<"messages">[] = [];
  let left = SUMMARY_TOKENS;
  for await (const next of oldestFirst) {
    const content = withFiles(next);
    left -= estimateTokens(content);
    if (next.createdAt > until || left < 0 || (await hasReadOver(ctx, MAX_BYTES_READ))) {
      return upToReply(messages, next);
    }
    messages.push({ ...next, content });
  }
  return settledTurns(messages);
}

/**
 * The reply to summarize up to, once enough of a chat no longer reaches its
 * model. A run that failed is tried again only when the chat has grown by as
 * much: nobody can send while one runs.
 */
export function replyToEndAt(
  thread: Doc<"threads">,
  { sent, leftOut }: { sent: ChatMessage[]; leftOut: Doc<"messages">[] },
): Id<"messages"> | undefined {
  const covered = upToReply(leftOut, sent[0]!);
  const failedAt = lastFailedAt(thread);
  const added = [...leftOut, ...sent].filter((message) => message.createdAt > failedAt);
  const isDue = holdAtLeast(covered, LEFT_OUT_TOKENS) && holdAtLeast(added, LEFT_OUT_TOKENS);
  return isDue ? covered.at(-1)?._id : undefined;
}
