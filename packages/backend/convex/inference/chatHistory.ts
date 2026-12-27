import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { leaveOutFilesOver } from "../uploads/storedSize";
import type { AttachmentForPrompt } from "./attachments";
import type { ModelKey } from "./billing";

/* Which part of a chat a turn sends to the model. Every turn sends the messages
   again with their files, so a chat that is too long for the model would never
   get another reply. The newest messages that fit go, and the model is told
   what is missing. The rest is summarized after the reply (summaryRange.ts). */

/** What each tier's model takes, in tokens (openrouter.ai, December 2026).
 *  Auto picks a model for each request, so it gets the smallest. */
const CONTEXT_TOKENS: Record<ModelKey, number> = {
  Auto: 262_000,
  Fast: 400_000,
  Basic: 262_000,
  Max: 500_000,
  Image: 262_000,
};

/** The chat's share of that. The rest is for the instructions, the chat's
 *  documents, what the tools return and the reply. */
const CHAT_SHARE = 0.6;

/** Most bytes read before the messages stop. A query may read 16 MiB in all. */
export const MAX_BYTES_READ = 8 * 1024 * 1024;
/** The same, with the messages that are left out read as well. */
const MAX_BYTES_READ_IN_ALL = 12 * 1024 * 1024;

/** About what a picture, or a file sent as it is, takes. */
const FILE_TOKENS = 1_500;
/** About what the fixed words of one card take. */
const CARD_TOKENS = 100;

export const START_LEFT_OUT =
  "[Earlier messages in this chat are left out here because it is too long. If the user asks about something you can't find, say you can't see that part of the chat any more and ask them to send it again.]";
const FILE_CUT = "\n\n...[cut here: the rest of this file is left out because the chat is too long]";
const FILE_LEFT_OUT = "It is left out because the chat is too long.";

/** A message with its files as the model gets them. */
export type ChatMessage = Omit<Doc<"messages">, "attachments"> & { attachments?: AttachmentForPrompt[] };

/** How many tokens of chat a turn on this model may send. `contextLength` is
 *  what a model set in the console takes. */
export function roomForChat(modelKey: ModelKey, contextLength?: number): number {
  return Math.floor((contextLength || CONTEXT_TOKENS[modelKey]) * CHAT_SHARE);
}

/** About what a model counts as one token. Characters alone won't do: a token
 *  holds four of ordinary prose, and one and a half of a spreadsheet full of
 *  numbers. An emoji is two characters, and `u` keeps them together. */
const TOKEN = /[a-z]{1,6}|\d{1,3}|[^\sa-z\d]/giu;

export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const _ of text.matchAll(TOKEN)) tokens += 1;
  return tokens;
}

/** The start of `text`, as far as `room` tokens go. `left` is the room after
 *  it, and below zero when the text was cut. */
function fitText(text: string, room: number) {
  let left = room;
  for (const { index } of text.matchAll(TOKEN)) {
    left -= 1;
    if (left < 0) return { text: text.slice(0, index), left };
  }
  return { text, left };
}

/** About what a message takes without its files. A card goes as a line of text,
 *  with a picture's whole prompt or an action's arguments in it. */
function ownTokens({ content, phases = [] }: ChatMessage): number {
  let tokens = estimateTokens(content) + CARD_TOKENS * phases.length;
  for (const phase of phases) {
    if (phase.kind === "image") tokens += estimateTokens(phase.prompt ?? "");
    if (phase.kind === "approval") tokens += estimateTokens(phase.arguments ?? "");
  }
  return tokens;
}

/** As much of a file as fits in `room` tokens. `left` is the room after it, and
 *  below zero when some of it didn't fit. */
export function fitFile(file: AttachmentForPrompt, room: number): { file: AttachmentForPrompt; left: number } {
  if (file.text === undefined) return { file, left: room - FILE_TOKENS };
  if (room <= 0) return { file: { ...file, text: undefined, skippedReason: FILE_LEFT_OUT }, left: -1 };
  const { text, left } = fitText(file.text, room);
  return { file: left < 0 ? { ...file, text: text + FILE_CUT } : file, left };
}

/** As much of a message's files as fits in `room` tokens, first file first. */
function fitFiles(files: AttachmentForPrompt[] | undefined, room: number) {
  let left = room;
  const fitted = files?.map((next) => {
    const fit = fitFile(next, left);
    left = fit.left;
    return fit.file;
  });
  return { files: fitted, left };
}

/** Whether these messages hold at least this many tokens, files included. */
export function holdAtLeast(messages: ChatMessage[], tokens: number): boolean {
  let left = tokens;
  return messages.some((message) => {
    left = fitFiles(message.attachments, left - ownTokens(message)).left;
    return left <= 0;
  });
}

/** Whether this query or mutation has read more than `limit` bytes so far. */
export async function hasReadOver(ctx: QueryCtx, limit: number): Promise<boolean> {
  const { bytesRead } = await ctx.meta.getTransactionMetrics();
  return bytesRead.used > limit;
}

const newestFirst = (ctx: QueryCtx, threadId: Id<"threads">, after: number, before: number) =>
  ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) =>
      q.eq("threadId", threadId).gt("createdAt", after).lt("createdAt", before),
    )
    .order("desc");

/**
 * The newest messages between two times that fit in `room` tokens, oldest
 * first. The newest question always goes, since the reply is to it.
 * `maxFileBytes` is a free plan's cap: a bigger file is only named.
 * `startLeftOut` says that older messages didn't fit.
 */
export async function readChatHistory(
  ctx: QueryCtx,
  { threadId, after, before, room, maxFileBytes }: {
    threadId: Id<"threads">;
    after: number;
    before: number;
    room: number;
    maxFileBytes?: number;
  },
): Promise<{ messages: ChatMessage[]; startLeftOut: boolean }> {
  const messages: ChatMessage[] = [];
  let left = room;
  let hasQuestion = false;
  for await (const next of newestFirst(ctx, threadId, after, before)) {
    const own = ownTokens(next);
    if ((hasQuestion && own > left) || (await hasReadOver(ctx, MAX_BYTES_READ))) {
      return { messages: messages.reverse(), startLeftOut: true };
    }
    const files =
      maxFileBytes !== undefined && next.role === "user"
        ? await leaveOutFilesOver(ctx, next.attachments, maxFileBytes)
        : next.attachments;
    const fitted = fitFiles(files, left - own);
    messages.push({ ...next, attachments: fitted.files });
    left = fitted.left;
    // An approved action adds a user message of its own after the question.
    hasQuestion ||= next.role === "user" && !next.approvalContinuation;
  }
  return { messages: messages.reverse(), startLeftOut: false };
}

/** A chat after `after` in its two parts, oldest first: what a turn with this
 *  much room sends, and the messages before it that are left out. */
export async function splitChat(
  ctx: QueryCtx,
  { threadId, after, room }: { threadId: Id<"threads">; after: number; room: number },
): Promise<{ sent: ChatMessage[]; leftOut: Doc<"messages">[] }> {
  const { messages: sent, startLeftOut } = await readChatHistory(ctx, { threadId, after, before: Infinity, room });
  const leftOut: Doc<"messages">[] = [];
  if (startLeftOut) {
    for await (const message of newestFirst(ctx, threadId, after, sent[0]!.createdAt)) {
      if (await hasReadOver(ctx, MAX_BYTES_READ_IN_ALL)) break;
      leftOut.push(message);
    }
  }
  return { sent, leftOut: leftOut.reverse() };
}

/** Reads bodies one after another, in the order they are asked for, until they
 *  hold `limit` characters. The prompt shows no more than that, so the rest
 *  stay unread and come back empty. */
export function readUpTo<Row>(limit: number, read: (row: Row) => Promise<string>) {
  let left = limit;
  let latest = Promise.resolve("");
  return (row: Row): Promise<string> => {
    latest = latest.then(async () => {
      const body = left > 0 ? await read(row) : "";
      left -= body.length;
      return body;
    });
    return latest;
  };
}
