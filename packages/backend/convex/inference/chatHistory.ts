import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { StreamModelConfig } from "../models";
import { leaveOutFilesOver } from "../uploads/storedSize";
import { assistantHistoryEvents, type AttachmentForPrompt } from "./attachments";
import type { ModelKey } from "./modelTiers";
import { wholeText } from "./wholeText";

/* How much of a chat a turn sends to its model. Every turn sends the messages
   again with their files, so a chat that outgrew the model would never get
   another reply. What people typed and every reply go. Files share the room
   that is left, the newest first, and the model is told what is missing. Whole
   messages that are left out are summarized after the reply (summaryRange.ts). */

/** What each tier's model takes, in tokens (December 2026). Auto picks a model
 *  for each request, and the ones it picks most take a million (openrouter.ai).
 *  Fast has a window of 400,000, but reads at most 272,000 of it
 *  (developers.openai.com). */
const CONTEXT_TOKENS: Record<Exclude<ModelKey, "Image">, number> = {
  Auto: 1_000_000,
  Fast: 272_000,
  Basic: 262_000,
  Max: 500_000,
};

/** The chat's share of that. The rest is for the instructions, the chat's
 *  documents, what the tools return and the reply, and because the count below
 *  is an estimate. */
const CHAT_SHARE = 0.65;
/** Typed text and replies take at most this share of the chat's room, so a new
 *  file always finds some. */
const TYPED_SHARE = 0.75;
/** A file that doesn't fit is cut to a number of these parts of the room. The
 *  cut then stays where it is for several turns, and a model charges far less
 *  for a start it has read before. */
const CUT_PARTS = 8;

/** Most bytes read before the messages stop. A query may read 16 MiB in all. */
export const MAX_BYTES_READ = 8 * 1024 * 1024;
/** The same, with the messages that are left out read as well. */
const MAX_BYTES_READ_IN_ALL = 12 * 1024 * 1024;

/** About what a picture, or a file sent as it is, takes. A phone photo takes
 *  2,350 on paid Fast and 2,200 on Free, the two models with the least room. */
const FILE_TOKENS = 2_500;
/** About what the fixed words around one file, or around a reply's lines, take. */
const LABEL_TOKENS = 100;

export const START_LEFT_OUT =
  "[Earlier messages in this chat are left out here because it is too long. If the user asks about something you can't find, say you can't see that part of the chat any more and ask them to send it again.]";
const FILE_CUT =
  "\n\n...[cut here: the rest of this file doesn't fit in this chat. If you need it, ask the user to send that part.]";
const FILE_LEFT_OUT =
  "It is left out because this chat is too long. If you need it, ask the user to attach it again.";

/** How many tokens of chat a turn on this model may send. A picture turn has no
 *  limit: it isn't sent the chat, and only looks for the last picture in it. */
export function roomForChat(
  modelKey: ModelKey,
  { custom, override }: Pick<StreamModelConfig, "custom" | "override">,
): number | undefined {
  if (modelKey === "Image" || custom?.capabilities.imageOutput) return undefined;
  const { contextLength } = (custom ?? override)?.capabilities ?? {};
  return Math.floor((contextLength || CONTEXT_TOKENS[modelKey]) * CHAT_SHARE);
}

/** About what a model counts as one token. Characters alone won't do: a token
 *  holds four of ordinary prose, and one and a half of a spreadsheet full of
 *  numbers. A space is free in front of a word, but not in front of a number or
 *  in a row. */
const TOKEN = /[A-Z]?[a-z]{1,5}|[A-Z]{1,3}|\d{1,3}|\s+(?=\s)|\s(?=\d)|[\t\n]|[^\sA-Za-z\d]/g;

export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const _ of text.matchAll(TOKEN)) tokens += 1;
  return tokens;
}

/** The start of `text`, as far as `room` tokens go. */
export function startOf(text: string, room: number): string {
  let left = room;
  for (const { index } of text.matchAll(TOKEN)) {
    if (left < 1) return wholeText(text.slice(0, index));
    left -= 1;
  }
  return text;
}

/** About what a message takes without what is in its files. What a reply's
 *  tools did goes to the model as lines of text, so those lines count and its
 *  steps don't: a thought is never sent. */
function ownTokens(message: ChatMessage): number {
  const { role, content, attachments = [] } = message;
  // What a lookup found isn't counted: only the newest few in a chat are sent.
  const lines = role === "assistant" ? assistantHistoryEvents(message, { lookups: new Set() }) : [];
  const labels = attachments.length + (lines.length > 0 ? 1 : 0);
  return estimateTokens([content, ...lines].join("\n")) + LABEL_TOKENS * labels;
}

const onlyNamed = (file: AttachmentForPrompt) => ({ ...file, text: undefined, skippedReason: FILE_LEFT_OUT });

/** As much of a message's files as fits in `room` tokens, first file first. One
 *  that doesn't fit is cut to a number of `part` tokens. */
function fitFiles(files: AttachmentForPrompt[] | undefined, room: number, part: number) {
  let left = room;
  const fitted = files?.map((file) => {
    if (file.skippedReason) return file;
    // Counting megabytes of text takes a while, and a query has one second.
    if (left <= 0) return onlyNamed(file);
    const free = left;
    left -= file.text === undefined ? FILE_TOKENS : estimateTokens(file.text);
    if (left >= 0) return file;
    const kept = Math.floor(free / part) * part;
    if (file.text === undefined || kept <= 0) return onlyNamed(file);
    return { ...file, text: startOf(file.text, kept) + FILE_CUT };
  });
  return { files: fitted, left };
}

/** A message with its files as the model gets them. */
export type ChatMessage = Omit<Doc<"messages">, "attachments"> & { attachments?: AttachmentForPrompt[] };

/** Whether these messages hold at least this many tokens, files included. */
export function holdAtLeast(messages: ChatMessage[], tokens: number): boolean {
  let left = tokens;
  return messages.some((message) => {
    left = fitFiles(message.attachments, left - ownTokens(message), 1).left;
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

type Range = {
  threadId: Id<"threads">;
  after: number;
  before: number;
  room?: number;
  maxFileBytes?: number;
};

/** The messages a turn sends, newest first, with their files still whole, and
 *  what they take without them. */
async function readNewest(ctx: QueryCtx, { threadId, after, before, room, maxFileBytes }: Range) {
  const typedRoom = room === undefined ? Infinity : room * TYPED_SHARE;
  const messages: ChatMessage[] = [];
  let typed = 0;
  let hasQuestion = false;
  let startLeftOut = false;
  for await (const next of newestFirst(ctx, threadId, after, before)) {
    const own = ownTokens(next);
    startLeftOut = (hasQuestion && typed + own > typedRoom) || (await hasReadOver(ctx, MAX_BYTES_READ));
    if (startLeftOut) break;
    const files =
      maxFileBytes !== undefined && next.role === "user"
        ? await leaveOutFilesOver(ctx, next.attachments, maxFileBytes)
        : next.attachments;
    messages.push({ ...next, attachments: files });
    typed += own;
    // An approved action adds a user message of its own after the question.
    hasQuestion ||= next.role === "user" && !next.approvalContinuation;
  }
  return { messages, typed, startLeftOut };
}

/**
 * The newest messages between two times, oldest first, with as much of their
 * files as fits in `room` tokens. The newest question always goes, since the
 * reply is to it. `maxFileBytes` is a free plan's cap: a bigger file is only
 * named. `startLeftOut` says that older messages are missing.
 */
export async function readChatHistory(
  ctx: QueryCtx,
  range: Range,
): Promise<{ messages: ChatMessage[]; startLeftOut: boolean }> {
  const { room } = range;
  const { messages, typed, startLeftOut } = await readNewest(ctx, range);
  if (room === undefined) return { messages: messages.reverse(), startLeftOut };

  let left = room - typed;
  const fitted = messages.map((message) => {
    // A reply's pictures go as a line of text, not as files.
    if (message.role === "assistant") return message;
    const fit = fitFiles(message.attachments, left, room / CUT_PARTS);
    left = fit.left;
    return { ...message, attachments: fit.files };
  });
  return { messages: fitted.reverse(), startLeftOut };
}

/** A chat after `after` in its two parts, oldest first: the messages a turn
 *  with this much room sends, and those before them that are left out. A reply
 *  goes with its question: a summary can only end at a reply, so a question
 *  left out on its own would be in neither. */
export async function splitChat(
  ctx: QueryCtx,
  { threadId, after, room }: { threadId: Id<"threads">; after: number; room: number },
): Promise<{ sent: ChatMessage[]; leftOut: ChatMessage[] }> {
  const { messages: sent, startLeftOut } = await readNewest(ctx, { threadId, after, before: Infinity, room });
  if (!startLeftOut) return { sent: sent.reverse(), leftOut: [] };

  const before = sent.at(-1)!.createdAt;
  const leftOut = sent.splice(sent.findLastIndex(({ role }) => role === "user") + 1);
  for await (const message of newestFirst(ctx, threadId, after, before)) {
    if (await hasReadOver(ctx, MAX_BYTES_READ_IN_ALL)) break;
    leftOut.push(message);
  }
  return { sent: sent.reverse(), leftOut: leftOut.reverse() };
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
