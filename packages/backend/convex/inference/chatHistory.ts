import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { ModelKey } from "./billing";

/* Which part of a chat a turn sends to the model. Every turn sends the messages
   again with their files, so a chat that is too long for the model would never
   get another reply. The newest messages that fit go, and the model is told
   what is missing. */

/** What each tier's model takes, in tokens (openrouter.ai, December 2026).
 *  Auto picks a model for each request and a paid Fast turn runs on Basic, so
 *  those two get the smallest. */
const CONTEXT_TOKENS: Record<ModelKey, number> = {
  Auto: 262_000,
  Fast: 262_000,
  Basic: 262_000,
  Max: 500_000,
  Image: 262_000,
};

/** The chat's share of that. The rest is for the instructions, the chat's
 *  documents, what the tools return and the reply. */
const CHAT_SHARE = 0.6;

/** Most bytes read before the messages stop. A query may read 16 MiB in all. */
const MAX_BYTES_READ = 8 * 1024 * 1024;

/** About what a picture, or a file sent as it is, takes. */
const FILE_TOKENS = 1_500;
/** About what one card takes: later turns get it as a line of text. */
const CARD_TOKENS = 100;

export const START_LEFT_OUT =
  "[The start of this chat is left out here because the chat is too long. If the user asks about something from before this point, say you can't see it any more and ask them to send it again.]";
const FILE_CUT = "\n\n...[cut here: the rest of this file is left out because the chat is too long]";
const FILE_LEFT_OUT = "It is left out because the chat is too long.";

/** How many tokens of chat a turn may send. `contextLength` is what a model
 *  picked in the console takes. */
export function roomForChat(modelKey: ModelKey, contextLength?: number): number {
  return Math.floor((contextLength || CONTEXT_TOKENS[modelKey]) * CHAT_SHARE);
}

/** About how many tokens a model counts in `text`. Characters alone won't do:
 *  a token holds four of ordinary prose, and one and a half of a spreadsheet
 *  full of numbers. */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const _ of text.matchAll(/[a-z]{1,6}|\d{1,3}|[^\sa-z\d]/gi)) tokens += 1;
  return tokens;
}

/** The message with as much of its files as fits in `room`, first file first. */
function fitFiles(message: Doc<"messages">, room: number) {
  let left = room;
  const attachments = message.attachments?.map((file) => {
    const tokens = file.text === undefined ? FILE_TOKENS : estimateTokens(file.text);
    const share = left / tokens;
    left -= tokens;
    if (file.text === undefined || share >= 1) return file;
    if (share <= 0) return { ...file, text: undefined, skippedReason: FILE_LEFT_OUT };
    return { ...file, text: file.text.slice(0, Math.floor(file.text.length * share)) + FILE_CUT };
  });
  return { message: attachments ? { ...message, attachments } : message, left };
}

/**
 * The newest messages between two times that fit in `room` tokens, oldest
 * first. The newest one always goes, since the reply is to it. `startLeftOut`
 * says that older ones didn't fit.
 */
export async function readChatHistory(
  ctx: QueryCtx,
  { threadId, after, before, room }: { threadId: Id<"threads">; after: number; before: number; room: number },
): Promise<{ messages: Doc<"messages">[]; startLeftOut: boolean }> {
  const newestFirst = ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) =>
      q.eq("threadId", threadId).gt("createdAt", after).lt("createdAt", before),
    )
    .order("desc");
  const messages: Doc<"messages">[] = [];
  let left = room;
  for await (const next of newestFirst) {
    const own = estimateTokens(next.content) + CARD_TOKENS * (next.phases?.length ?? 0);
    const { bytesRead } = await ctx.meta.getTransactionMetrics();
    if (messages.length > 0 && (own > left || bytesRead.used > MAX_BYTES_READ)) {
      return { messages: messages.reverse(), startLeftOut: true };
    }
    const fitted = fitFiles(next, left - own);
    messages.push(fitted.message);
    left = fitted.left;
  }
  return { messages: messages.reverse(), startLeftOut: false };
}

/** Reads bodies in order until they hold `limit` characters. The prompt shows
 *  no more than that, so the rest stay unread and come back empty. */
export async function readBodies<Row>(
  rows: Row[],
  read: (row: Row) => Promise<string>,
  limit: number,
): Promise<string[]> {
  const bodies: string[] = [];
  let characters = 0;
  for (const row of rows) {
    const body = characters < limit ? await read(row) : "";
    characters += body.length;
    bodies.push(body);
  }
  return bodies;
}
