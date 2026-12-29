"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import {
  isTerminal,
  useThreadMessagePages,
  type ChatMessage,
} from "../messages";
import { inlineImagesRejection, lockedRequestRejection } from "@whirl/backend/convex/uploads/limits";
import { convexTokenOptions } from "../convex-token";
import { ANALYTICS_EVENTS, captureEvent } from "../posthog";
import { isSealed, open, seal } from "./crypto";
import {
  keySessionOf,
  readHeldKey,
  readKey,
  readPlaintext,
  rememberPlaintext,
  useIsThreadOpen,
} from "./keyring";
import {
  clearLockedTurn,
  beginLockedTurn,
  runLockedTurnWhenReady,
  stopLockedTurn,
  useLockedTurns,
  type LockedTurnRequest,
} from "./stream";
import { lockedSendRejection, useLockedModelPolicy } from "./locked-models";
import { titleFromPrompt } from "./thread-lock";
import {
  type LockedEditSnapshot,
  type LockedSnapshot,
  keepIfUnchanged,
  openTranscriptSnapshot,
  reuseOpenedRow,
  snapshotLockedEdit,
  useDeliveredRevision,
} from "./transcript-revision";
import { LOCKED_HISTORY_LOADING, sendIfSameUnlock } from "./send-history";

export { snapshotLockedEdit, type LockedEditSnapshot, type LockedSnapshot };

/* Reading and writing a locked thread from the tab that holds its key.

   Two things make this different from the ordinary transcript:

     - Every body arrives sealed and has to be opened before it can be
       rendered. Openings are cached by ciphertext, so a Convex push that
       changes one row doesn't re-decrypt the other ninety-nine.
     - A reply in flight isn't in the database at all — it's in this tab's
       stream buffer (lib/locked/stream.ts), and gets merged onto its
       message row on the way past. */

const UNREADABLE = "FES AI can't unlock this message.";

/**
 * The thread's messages, opened. `undefined` until the first pass finishes,
 * so nothing paints ciphertext for a frame.
 *
 * Rows keep their object identity whenever their opened text is unchanged —
 * the transcript's memoized rows depend on it, and a locked thread would
 * otherwise re-render its whole history on every push.
 */
export function useOpenedMessages(
  threadId: string | null,
  enabled: boolean,
): LockedSnapshot | undefined {
  const { raw: loaded, older } = useThreadMessagePages(threadId, enabled);
  /* A locked turn sends its own history to the model (the server can't
     read it), so this view needs the whole transcript, as before the query
     was paginated: keep pulling older pages until there are none, and hold
     the transcript back until then so a send never goes out short. Each
     page is still its own bounded read. */
  const { hasOlder, loadingOlder, loadOlder } = older;
  useEffect(() => {
    if (hasOlder && !loadingOlder) loadOlder();
  }, [hasOlder, loadingOlder, loadOlder]);
  const raw = hasOlder ? undefined : loaded;
  /* Delivered in the same client snapshot as `raw`; it joins those rows in
     one snapshot object once they are all open (transcript-revision.ts). */
  const deliveredRevision = useDeliveredRevision(enabled ? threadId : null);

  /* Rows and revision as ONE immutable object, replaced whole by a single
     setState, so nothing can render (or send) one without the other. */
  const [snapshot, setSnapshot] = useState<LockedSnapshot | undefined>(undefined);
  /* The last committed result, so an unchanged row can be handed back by
     reference instead of rebuilt. Written on commit, read in the async pass. */
  const previous = useRef<LockedSnapshot | undefined>(undefined);
  useEffect(() => {
    previous.current = snapshot;
  }, [snapshot]);

  /* Nothing to show (no thread, rows still loading, or the chat is locked):
     drop the opened snapshot right away, during render, so no plaintext is
     held past a relock and no effect has to reset state synchronously. */
  const inactive = !threadId || !raw || !enabled;
  if (inactive && snapshot !== undefined) setSnapshot(undefined);

  useEffect(() => {
    if (!threadId || !raw || !enabled) return;
    const key = readKey(threadId);
    if (!key) return;

    let live = true;
    const revision = deliveredRevision;
    void (async () => {
      const byId = new Map(
        (previous.current?.messages ?? []).map((message) => [message.id, message]),
      );
      const next = await openTranscriptSnapshot({
        rows: raw,
        revision,
        isCurrent: () => live,
        openRow: async (message) => {
          let content = message.content;
          if (isSealed(content)) {
            const cached = readPlaintext(content);
            if (cached !== undefined) {
              content = cached;
            } else {
              try {
                const body = await open(key, content);
                rememberPlaintext(message.content, body);
                content = body;
              } catch {
                content = UNREADABLE;
              }
            }
          }
          return reuseOpenedRow(byId.get(message.id), message, content);
        },
      });
      if (next) setSnapshot((current) => keepIfUnchanged(current, next));
    })();

    return () => {
      live = false;
    };
  }, [threadId, raw, enabled, deliveredRevision]);

  return inactive ? undefined : snapshot;
}

/**
 * The transcript with the in-flight reply painted onto it.
 *
 * A locked reply exists nowhere but this tab until it finishes, so the row
 * the database has is empty and the text — and the reasoning, when the
 * thinking gate is on — is merged on here. The reasoning rides as an
 * ordinary pending `thought` phase, which is what the transcript already
 * knows how to draw; unlike every other thread's, it's never written down.
 */
export function useLockedTranscript(
  threadId: string | null,
): LockedSnapshot | undefined {
  const isOpen = useIsThreadOpen(threadId);
  const stored = useOpenedMessages(threadId, isOpen);
  const turns = useLockedTurns();

  /* The in-flight text is painted onto the rows; the revision is the one
     those rows came with. Still one object per snapshot. */
  return useMemo(() => {
    if (!stored || turns.size === 0) return stored;
    let touched = false;
    const merged = stored.messages.map((message) => {
      const turn = turns.get(message.id);
      if (!turn || isTerminal(message.status)) return message;
      touched = true;
      return {
        ...message,
        content: turn.text,
        ...(turn.reasoning
          ? {
              phases: [
                {
                  kind: "thought",
                  text: turn.reasoning,
                  contentOffset: 0,
                  // Settles the moment text starts arriving, same as the
                  // server-driven path's reasoning-end.
                  pending: !turn.started,
                },
              ] satisfies ChatMessage["phases"],
            }
          : {}),
      };
    });
    return touched
      ? Object.freeze({ messages: merged, revision: stored.revision })
      : stored;
  }, [stored, turns]);
}

/* ---- sending -------------------------------------------------------- */

/** What the model is handed for one turn. The reply in flight is an empty
 *  row until it lands, so blank messages drop out rather than reaching the
 *  provider as a turn with nothing in it. The one exception is this turn's
 *  own prompt when it carries images: a photo sent with no words is still a
 *  prompt, so it stays as a user turn with empty text. A failed reply drops
 *  out too: its text is our error, not something the model said. */
function toWireMessages(messages: ChatMessage[], keepLast: boolean): LockedTurnRequest["messages"] {
  const lastIndex = messages.length - 1;
  return messages
    .filter(
      (message, index) =>
        message.status !== "error" &&
        (message.content.trim().length > 0 || (keepLast && index === lastIndex)),
    )
    .map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.fromSharedChat ? { fromSharedChat: true } : {}),
    }));
}

/** This turn's images only ever ride on its own prompt. */
const LOCKED_IMAGES_NEED_PROMPT =
  "FES AI cannot attach the photo to this turn. Send the photo again.";

/** The wire messages for one turn: the opened history plus this turn's
 *  images on its own prompt, the last message, which must be the user's.
 *  Images never move to another role or an earlier turn (the server drops
 *  images on an assistant turn), so anything else is refused, not sent
 *  without the photo. The send's size check and the stream build it the
 *  same way, so the check measures what actually goes out. */
export function lockedWireMessages(messages: ChatMessage[], images?: string[]): LockedTurnRequest["messages"] {
  const hasImages = images !== undefined && images.length > 0;
  if (hasImages && messages[messages.length - 1]?.role !== "user") {
    throw new Error(LOCKED_IMAGES_NEED_PROMPT);
  }
  const wire = toWireMessages(messages, hasImages);
  if (hasImages) {
    wire[wire.length - 1] = { ...wire[wire.length - 1]!, images };
  }
  return wire;
}

/** Stands in for a reply id not minted yet: longer than any Convex id
 *  (about 32 characters), so the estimate is never low. */
const ID_PLACEHOLDER = "x".repeat(64);

/** Why this turn's request would be refused for its size or shape, or null.
 *  Measured on the JSON the stream posts (lib/locked/stream.ts): the real
 *  ids when known (drive), else ID_PLACEHOLDER and a UUID-length attempt
 *  id (a send, before its rows exist). `attemptId: null` is a legacy turn
 *  that sends none. */
export function lockedTurnRequestRejection(args: {
  threadId: string;
  model: string;
  thinking: boolean;
  messages: LockedTurnRequest["messages"];
  assistantId?: string;
  attemptId?: string | null;
}): string | null {
  const attemptId = args.attemptId === undefined ? "x".repeat(36) : args.attemptId;
  return lockedRequestRejection(
    JSON.stringify({
      threadId: args.threadId,
      assistantId: args.assistantId ?? ID_PLACEHOLDER,
      model: args.model,
      thinking: args.thinking,
      messages: args.messages,
      ...(attemptId ? { attemptId } : {}),
    }),
  );
}

/** A run with no model recorded on its reply row is refused, not guessed. */
export const LOCKED_NO_MODEL_MESSAGE =
  "FES AI does not know which model wrote this reply, so it cannot run it again. Send the prompt as a new message.";
/** Photos in a locked chat are never stored, so a prompt that was only a
 *  photo has nothing left to run on: refused, never rerun without it. */
export const LOCKED_PROMPT_GONE_MESSAGE =
  "This prompt was only a photo, and locked chats never keep photos. Send the photo again.";

/** Why this run (send, retry or edit) would be refused, or null: checked
 *  on the transcript it would send, BEFORE anything is written, so a
 *  refusal leaves the prompt and the reply exactly as they were. `drive`
 *  runs it again on the real request as a backstop. */
export function lockedRunProblem(args: {
  threadId: string;
  model: string;
  thinking: boolean;
  /** Everything the model is handed, ending with the prompt. */
  messages: ChatMessage[];
  images?: string[];
  assistantId?: string;
  attemptId?: string | null;
}): string | null {
  if (!args.model) return LOCKED_NO_MODEL_MESSAGE;
  const images = args.images ?? [];
  const prompt = args.messages[args.messages.length - 1];
  if (prompt?.role !== "user") {
    return images.length > 0 ? LOCKED_IMAGES_NEED_PROMPT : LOCKED_PROMPT_GONE_MESSAGE;
  }
  if (prompt.content.trim().length === 0 && images.length === 0) {
    return LOCKED_PROMPT_GONE_MESSAGE;
  }
  const tooBig = inlineImagesRejection(images);
  if (tooBig) return tooBig;
  return lockedTurnRequestRejection({
    threadId: args.threadId,
    model: args.model,
    thinking: args.thinking,
    messages: lockedWireMessages(args.messages, images),
    ...(args.assistantId !== undefined ? { assistantId: args.assistantId } : {}),
    ...(args.attemptId !== undefined ? { attemptId: args.attemptId } : {}),
  });
}

export type LockedSendArgs = {
  threadId: string;
  text: string;
  model: string;
  thinking: boolean;
  /** Data URLs for images picked this turn — never uploaded, never stored. */
  images?: string[];
  /** The transcript as it stands, already opened. */
  history: ChatMessage[];
  /** The unlock Send was pressed in (keyring session); the send is refused
   *  if the chat is in a different one by the time it leaves. */
  session?: number;
};

export function useLockedMessageActions() {
  const { getToken, sessionClaims } = useAuth();
  const audience = sessionClaims?.aud;
  /* Retrying or editing reuses the model the row was written with, and that
     model may have lost its zero-retention endpoints since. Checked here so
     every path into a locked turn refuses the same way, not just the first
     send. */
  const policy = useLockedModelPolicy();
  const sendLockedMessage = useMutation(api.lockedThreads.sendLockedMessage);
  const finishLockedTurn = useMutation(api.lockedThreads.finishLockedTurn);
  const resetLockedTurn = useMutation(api.lockedThreads.resetLockedTurn);
  const editLockedMessage = useMutation(api.lockedThreads.editLockedMessage);

  /* Runs a turn end to end: stream it, seal what came back, store that.
     Shared by send, retry and edit, which differ only in how the assistant
     row came to exist.

     It never rejects. Whatever goes wrong — an expired session, a dead
     connection, a provider that hangs up — the row it was given gets a
     terminal status before this returns, because the alternative is a reply
     that shimmers until the watchdog cron notices three minutes later. */
  const drive = useCallback(
    async ({
      threadId,
      assistantId,
      key,
      model,
      thinking,
      messages,
      images,
      attemptId,
    }: {
      threadId: string;
      assistantId: string;
      /** This tab's attempt at the reply; the seal is refused once another
       *  attempt (a retry elsewhere) has replaced it. */
      attemptId?: string;
      key: CryptoKey;
      model: string;
      thinking: boolean;
      messages: ChatMessage[];
      images?: string[];
    }) => {
      const rejection = lockedSendRejection(model, policy);
      let text = "";
      let failure: string | undefined = rejection ?? undefined;
      let stopped = false;
      let settledElsewhere = false;
      let outputTokens: number | undefined;
      let durationMs: number | undefined;
      /* Running from here, before the token is fetched: Stop pressed while
         it is on its way settles the turn at once as stopped, sends nothing,
         and the token's late answer is ignored (runLockedTurnWhenReady). */
      const controller = beginLockedTurn(assistantId);

      try {
        if (rejection) throw new Error(rejection);
        /* Every run (send, retry, edit) was checked before anything was
           written; checked again here on its real request (real ids) as a
           backstop: the server's 413, as a plain reply error. */
        const problem = lockedRunProblem({
          threadId,
          assistantId,
          attemptId: attemptId ?? null,
          model,
          thinking,
          messages,
          ...(images ? { images } : {}),
        });
        if (problem) throw new Error(problem);
        const wire = lockedWireMessages(messages, images);

        const result = await runLockedTurnWhenReady({
          assistantId,
          controller,
          acquire: () => getToken(convexTokenOptions(audience)),
          request: (token) => ({
            threadId,
            assistantId,
            model,
            thinking,
            messages: wire,
            token,
            ...(attemptId ? { attemptId } : {}),
          }),
        });
        settledElsewhere = result.settled === true;
        text = result.text;
        failure = result.error;
        stopped = result.stopped === true;
        outputTokens = result.outputTokens;
        durationMs = result.durationMs;
      } catch (cause) {
        if (controller.signal.aborted) {
          // Stopped while getting ready: a stop, not a failure.
          stopped = true;
        } else {
          failure =
            cause instanceof Error
              ? cause.message
              : "FES AI cannot generate this reply. Try again.";
        }
      }

      const hasText = text.trim().length > 0;
      // A reply that produced nothing at all is an error, whatever went
      // wrong; one that was cut off keeps its text and says it stopped.
      const status =
        failure && !hasText
          ? "error"
          : failure || stopped
            ? "stopped"
            : "complete";

      /* Another tab retried this reply, or it already settled: the row is
         not this attempt's any more, so there is nothing to write. */
      if (settledElsewhere) {
        clearLockedTurn(assistantId, controller);
        return { text, error: undefined, stopped: false };
      }

      /* The reply, or why there isn't one. Sealed either way. */
      const kept = hasText ? text : (failure ?? "");

      try {
        await finishLockedTurn({
          threadId: threadId as Id<"threads">,
          assistantId: assistantId as Id<"messages">,
          ...(attemptId ? { attemptId } : {}),
          content: kept ? await seal(key, kept) : "",
          status,
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
        });
        // Its returned revision is not applied locally: the next
        // subscription snapshot carries the settled row and the new
        // revision together (transcript-revision.ts).
      } catch {
        /* Even the settle failed — the watchdog is the backstop for exactly
           this, and it'll reap the row within a few minutes. */
      }
      clearLockedTurn(assistantId, controller);

      if (failure) {
        captureEvent(ANALYTICS_EVENTS.lockedTurnFailed, { had_text: hasText });
      }
      return { text, error: failure, stopped };
    },
    [getToken, audience, finishLockedTurn, policy],
  );

  const send = useCallback(
    async ({
      threadId,
      text,
      model,
      thinking,
      images,
      history,
      session,
    }: LockedSendArgs) => {
      const held = readHeldKey(threadId);
      if (!held) throw new Error("This chat is locked. Unlock it first.");
      const { key, lockId } = held;
      /* The server refuses the same (lockedInference.ts): the image caps,
         then the whole request, opened transcript and framing included, the
         way the server measures it. Checked here so nothing is sealed or
         sent for a turn that can't run, with the same plain message instead
         of a 413 after sealing. A photo with no words is a prompt too. */
      const problem = lockedRunProblem({
        threadId,
        model,
        thinking,
        messages: [...history, { id: "pending:check", role: "user", content: text, createdAt: Date.now() }],
        ...(images ? { images } : {}),
      });
      if (problem) throw new Error(problem);

      const isFirst = history.length === 0;
      /* Rechecked after sealing, right before the mutation: a relock while
         sealing refuses (LOCKED_SESSION_CHANGED) and sends nothing. */
      const { assistantId, attemptId } = await sendIfSameUnlock({
        isSameUnlock: () =>
          session === undefined || keySessionOf(threadId) === session,
        prepare: async () => ({
          content: await seal(key, text),
          ...(isFirst
            ? { lockedTitle: await seal(key, titleFromPrompt(text)) }
            : {}),
        }),
        mutate: (sealed) =>
          sendLockedMessage({
            threadId: threadId as Id<"threads">,
            ...sealed,
            model,
            thinking,
            // Ask for an attempt id: the seal and the stream are tied to it.
            attempts: true,
            lockId,
          }),
      });
      // Its revision arrives with its rows in the next snapshot.

      captureEvent(ANALYTICS_EVENTS.lockedTurnSent, {
        model,
        thinking,
        image_count: images?.length ?? 0,
        text_length: text.length,
      });

      const outgoing: ChatMessage = {
        id: `pending:${assistantId}`,
        role: "user",
        content: text,
        createdAt: Date.now(),
      };
      /* Deliberately not awaited: what unblocks the composer is the message
         having left, not the reply having landed. Holding this promise open
         for the length of a turn would keep the send button spinning and
         the attachment tray full until the model finished. `drive` settles
         the row whatever happens, so nothing needs catching out here. */
      void drive({
        threadId,
        assistantId,
        attemptId,
        key,
        model,
        thinking,
        messages: [...history, outgoing],
        ...(images && images.length > 0 ? { images } : {}),
      });
    },
    [sendLockedMessage, drive],
  );

  /** Run a settled reply again on the same row. */
  const retry = useCallback(
    async (
      threadId: string,
      message: ChatMessage,
      /** The snapshot the Retry button was rendered from. */
      snapshot: LockedSnapshot,
    ) => {
      const held = readHeldKey(threadId);
      if (!held) throw new Error("This chat is locked. Unlock it first.");
      const { key, lockId } = held;
      if (snapshot.revision === undefined) throw new Error(LOCKED_HISTORY_LOADING);
      const history = snapshot.messages;
      // Everything up to (not including) the reply being regenerated.
      const index = history.findIndex((row) => row.id === message.id);
      if (index < 0) throw new Error(LOCKED_HISTORY_LOADING);
      const prompt = history.slice(0, index);
      /* Whatever the row was written with. */
      const model = message.model ?? "";
      const thinking = message.thinking ?? false;
      /* Checked before the reply is reopened: a run that can't go (too
         large, no model recorded, a photo-only prompt whose photo is gone)
         is refused here and the reply stays exactly as it was. */
      const problem =
        lockedRunProblem({
          threadId,
          assistantId: message.id,
          model,
          thinking,
          messages: prompt,
        }) ?? lockedSendRejection(model, policy);
      if (problem) throw new Error(problem);
      /* The revision of the very transcript on screen: if anything was
         written since, the server refuses rather than answer old text. */
      const { attemptId } = await resetLockedTurn({
        threadId: threadId as Id<"threads">,
        assistantId: message.id as Id<"messages">,
        attempts: true,
        transcriptRevision: snapshot.revision,
        lockId,
      });
      await drive({
        threadId,
        assistantId: message.id,
        attemptId,
        key,
        model,
        thinking,
        messages: prompt,
      });
    },
    [resetLockedTurn, drive, policy],
  );

  /** Rewrite a prompt and regenerate the reply that followed it. */
  const edit = useCallback(
    async (
      threadId: string,
      messageId: string,
      content: string,
      /** The snapshot the save was rendered from. */
      snapshot: LockedSnapshot,
      /** What the tab rendered when the editor opened (snapshotLockedEdit). */
      opened?: LockedEditSnapshot,
    ) => {
      const held = readHeldKey(threadId);
      if (!held) throw new Error("This chat is locked. Unlock it first.");
      const { key, lockId } = held;
      const history = snapshot.messages;
      const index = history.findIndex((row) => row.id === messageId);
      const seen = opened ?? snapshotLockedEdit(snapshot, messageId);
      if (seen.transcriptRevision === undefined || index < 0) {
        throw new Error(LOCKED_HISTORY_LOADING);
      }
      const rewritten = history.map((row) =>
        row.id === messageId ? { ...row, content } : row,
      );
      /* The reply the save reopens, checked on the transcript it would
         send BEFORE the edit is written: a refusal leaves both the prompt
         and the reply as they were (the editor keeps the typed text). */
      const replyRow = seen.replyId
        ? history.find((row) => row.id === seen.replyId)
        : undefined;
      if (seen.replyId) {
        const model = replyRow?.model ?? "";
        const problem =
          lockedRunProblem({
            threadId,
            assistantId: seen.replyId,
            model,
            thinking: replyRow?.thinking ?? false,
            messages: rewritten.slice(0, index + 1),
          }) ?? lockedSendRejection(model, policy);
        if (problem) throw new Error(problem);
      }
      /* One server step saves the edit and reopens the reply after it under
         a fresh attempt, so another tab can't land between the two. It names
         the transcript, prompt and reply as this tab saw them when the
         editor opened; if anything changed since, the server refuses and
         writes nothing. */
      const reopened = await editLockedMessage({
        threadId: threadId as Id<"threads">,
        messageId: messageId as Id<"messages">,
        content: await seal(key, content),
        attempts: true,
        lockId,
        transcriptRevision: seen.transcriptRevision,
        replyId: seen.replyId as Id<"messages"> | null,
        ...(seen.promptUpdatedAt !== undefined
          ? { promptUpdatedAt: seen.promptUpdatedAt }
          : {}),
        ...(seen.replyUpdatedAt !== undefined
          ? { replyUpdatedAt: seen.replyUpdatedAt }
          : {}),
      });
      if (!reopened.assistantId) return;

      const reply = history.find((row) => row.id === reopened.assistantId);
      await drive({
        threadId,
        assistantId: reopened.assistantId,
        attemptId: reopened.attemptId ?? undefined,
        key,
        model: reply?.model ?? "",
        thinking: reply?.thinking ?? false,
        messages: rewritten.slice(0, index + 1),
      });
    },
    [editLockedMessage, drive, policy],
  );

  /** Cut the running reply off. The turn's own promise settles the row with
   *  whatever had painted, so there's nothing to write here. */
  const stop = useCallback((messages: ChatMessage[]) => {
    const live = [...messages]
      .reverse()
      .find(
        (message) => message.role === "assistant" && !isTerminal(message.status),
      );
    if (!live) return;
    stopLockedTurn(live.id);
    captureEvent(ANALYTICS_EVENTS.generationStopped, {
      had_content: live.content.length > 0,
    });
  }, []);

  return useMemo(
    () => ({ send, retry, edit, stop }),
    [send, retry, edit, stop],
  );
}
