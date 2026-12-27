import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";

/* A turn keeps running for a moment after its reply has moved on: Stop settles
   the reply at once, and Try again hands the same row to a new turn. So every
   write a turn makes to its reply names the attempt it belongs to (the stream
   it runs on), and the mutation checks it in its own transaction. Whichever of
   Stop and the write lands second sees the other.

   No imports from the rest of the backend: every file with a reply write loads
   this one, and its validator has to exist before theirs are built. */

/** A turn's reply and the stream it runs on: what every write passes. */
export type ReplyAttempt = { assistantId: Id<"messages">; streamId: string };

/** The attempt behind a write. Optional for one reason: a turn that was already
 *  running when this shipped calls these mutations without it. It can't say
 *  which attempt it is, so only a Stop is held against it. */
export const attemptStreamId = v.optional(v.string());

type Reply = Pick<Doc<"messages">, "status" | "streamId">;

const LIVE: ReadonlySet<string> = new Set(["thinking", "searching", "streaming"]);

/** False once Try again gave the reply to a newer turn. */
export function isCurrentAttempt(reply: Reply, streamId: string | undefined): boolean {
  return streamId === undefined || reply.streamId === streamId;
}

/** Whether a turn may still add to its reply: only while the reply is running,
 *  and running for this turn. A deleted reply has ended too. */
export function isOpenAttempt(reply: Reply | null, streamId: string | undefined): boolean {
  if (!reply) return false;
  if (streamId === undefined) return reply.status !== "stopped";
  return reply.streamId === streamId && LIVE.has(reply.status ?? "");
}

const REPLY_ENDED = "REPLY_ENDED";

/** isOpenAttempt for a write that has to hand back what it made. */
export function assertOpenAttempt(reply: Reply, streamId: string | undefined): void {
  if (isOpenAttempt(reply, streamId)) return;
  throw new ConvexError({ code: REPLY_ENDED, message: "This reply has ended." });
}

/** The error assertOpenAttempt throws, as an action sees it. */
export function isReplyEnded(error: unknown): boolean {
  if (!(error instanceof ConvexError)) return false;
  const data = error.data as { code?: unknown } | null;
  return typeof data === "object" && data !== null && data.code === REPLY_ENDED;
}
