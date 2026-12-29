"use client";

import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { IconAlertTriangleFilled, IconLoader2 } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import type { EditedTags } from "@/lib/edited-tags";
import {
  computeIsGenerating,
  type ChatMessage,
  type OlderMessages,
} from "@/lib/messages";
import type { DefaultModel } from "@/lib/models";
import { EASE_OUT } from "@/lib/motion";
import { onDemand, useOnDemand } from "@/lib/on-demand";
import { MASK_TEXT } from "@/lib/replay-guard";
import { useAnchoredQuestion } from "@/lib/use-anchored-question";
import { useFollowsReply } from "@/lib/use-follows-reply";
import { useSendGlide } from "@/lib/use-send-glide";
import { cn } from "@/lib/utils";
import { isChunkLoadError } from "@/components/errors/client-errors";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";

/* The transcript: a message-scroller that opens at the live edge, pins
   itself there while replies stream, and anchors each fresh user turn to
   the top with a peek of what came before. Purely presentational — the
   live face (chat-view.tsx) feeds it Convex messages, the debug page
   feeds it fixtures.

   The tall bottom padding keeps the last turn clear of the translucent
   composer floating over this pane. It reads --dock-clearance (published
   by chat-view's dock observer) so a tall composer face — the question
   form — reserves real room instead of covering the transcript; the
   11rem floor keeps standalone uses (share viewer, debug) unchanged. */

const PREVIOUS_TURN_PEEK_PX = 72;
const EDGE_THRESHOLD_PX = 128;
/* Ask for the next older page while the reader is still this far from the
   top, so scrolling up rarely meets the spinner. */
const OLDER_PREFETCH_PX = 800;
/* Opening a thread scrolls it to the live edge; scroll events before that
   settles are the scroller's own, not the reader heading for older turns. */
const OLDER_ARM_DELAY_MS = 600;

/* A row brings everything a reply can hold: markdown, math, highlighted
   code, every result card. That is over a third of the app's JavaScript and
   home shows none of it, so it loads on its own: in an idle moment on home
   (app-shell.tsx), at once on a page that opens on a chat (WarmMessages). */
export const messageRows = onDemand(() => import("./message-row"));

/** Loads the rows' code while an access check still hides the chat. Goes
 *  outside the gate: nothing inside it runs until the check is through. */
export function WarmMessages() {
  useEffect(() => messageRows.warm(), []);
  return null;
}

/** Save an edited prompt; may return a promise (see ThreadView). */
export type EditHandler = (
  message: ChatMessage,
  content: string,
  opened?: unknown,
  tags?: EditedTags,
) => void | Promise<unknown>;

export function ThreadView({
  messages: loadedMessages,
  onRetryMessage,
  onEditMessage,
  onEditStart,
  onBranchMessage,
  onRollbackMessage,
  defaultScrollPosition = "end",
  contentClassName,
  older,
}: {
  /** `undefined` while the thread is still loading — draws the spinner. */
  messages: ChatMessage[] | undefined;
  onRetryMessage?: (message: ChatMessage, onDefaultModel?: DefaultModel) => void;
  /** Save an edited user prompt (and regenerate the reply after it).
   *  `opened` is what onEditStart returned when the editor opened. A
   *  returned promise that rejects reopens the editor with the typed text. */
  onEditMessage?: EditHandler;
  /** Snapshot what the editor is editing, at the moment it opens. */
  onEditStart?: (message: ChatMessage) => unknown;
  /** Branch the thread at an assistant reply into a fresh thread. */
  onBranchMessage?: (message: ChatMessage) => void;
  /** Delete everything after an assistant reply. */
  onRollbackMessage?: (message: ChatMessage) => void;
  /** Where the scroller opens: the live edge (default) or the top —
   *  a shared conversation reads from the beginning. */
  defaultScrollPosition?: "start" | "end";
  /** Extra classes for the transcript column. The app thread sits below its
   *  own strip and needs little space on top; a locked one still pads for the
   *  corner; the share viewer's in-flow header needs none. */
  contentClassName?: string;
  /** The transcript is paged newest first: older turns load as the reader
   *  scrolls up. Absent for fixtures and fully loaded transcripts. */
  older?: OlderMessages;
}) {
  /* Messages with no rows to draw them are still loading: one spinner covers
     both waits, and the transcript makes its one entrance after them. */
  const rows = useOnDemand(messageRows);
  const messages = rows ? loadedMessages : undefined;
  /* Rollback is a checkpoint action — pointless on the last message, and
     off the table entirely while a reply is still writing itself. */
  const generating = computeIsGenerating(messages);
  const anchoredQuestion = useAnchoredQuestion(messages);
  /* A fresh send's anchor jump becomes a glide (lib/use-send-glide.ts). */
  const viewportRef = useRef<HTMLDivElement>(null);
  useSendGlide(messages, viewportRef);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const attachViewport = useCallback((el: HTMLDivElement | null) => {
    viewportRef.current = el;
    setViewport(el);
  }, []);
  useLoadOlderOnScrollUp(viewport, messages, older);
  const followsReply = useFollowsReply(generating, viewport);
  return (
    /* Censored in session replay, at the one place every transcript passes
       through: the chat face, the share viewer and the debug page all mount
       this. Layout survives, the words do not — see lib/replay-guard.ts. */
    <div className={cn("h-full min-h-0", MASK_TEXT)}>
      <AnimatePresence mode="wait" initial={false}>
        {rows === null || messages === undefined ? (
          <motion.div
            key="thread-loading"
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            className="flex h-full items-center justify-center"
          >
            <IconLoader2
              size={20}
              className="animate-spin text-muted-foreground"
            />
          </motion.div>
        ) : (
          /* No blur on the way in: this wrapper holds the entire transcript,
             and a filter left on it (even blur(0)) would keep the scroller
             off the compositor for the rest of the thread — every scroll
             frame re-rasterizing the whole history through a filter pass.
             The fade and the rise read the same anyway. */
          <motion.div
            key="thread-content"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              opacity: { duration: 0.22, ease: EASE_OUT },
              y: { type: "spring", stiffness: 520, damping: 38 },
            }}
            className="h-full min-h-0"
          >
            {/* autoScroll only while a reply is writing itself: with it
                always on, the scroller re-latched onto the live edge the
                moment the reader sat near the bottom — overriding the
                claimScrollIntent handoff — and the next resize (opening a
                tool-use stack) scrollToEnd'ed mid-animation: a visible
                flicker. At rest the view stays exactly where it is. */}
            <MessageScrollerProvider
              autoScroll={followsReply}
              defaultScrollPosition={defaultScrollPosition}
              scrollEdgeThreshold={EDGE_THRESHOLD_PX}
              scrollPreviousItemPeek={PREVIOUS_TURN_PEEK_PX}
            >
              <MessageScroller>
                <MessageScrollerViewport
                  ref={attachViewport}
                  className="px-3 md:px-6"
                >
                  <MessageScrollerContent
                    className={cn(
                      "mx-auto w-full max-w-2xl pt-8 pb-[max(11rem,calc(var(--dock-clearance,0px)+0.75rem))]",
                      contentClassName,
                    )}
                  >
                    {older?.hasOlder && (
                      /* Fixed height whether or not it spins, so the rows
                         below don't hop when a page starts loading. */
                      <div
                        aria-hidden
                        className="flex h-8 items-center justify-center"
                      >
                        {older.loadingOlder && (
                          <IconLoader2
                            size={16}
                            className="animate-spin text-muted-foreground"
                          />
                        )}
                      </div>
                    )}
                    {messages.map((message, index) => (
                      <rows.MessageRow
                        key={`${message.id}:${message.streamId ?? ""}`}
                        message={message}
                        isAnchored={message.id === anchoredQuestion}
                        canRollback={
                          index < messages.length - 1 && !generating
                        }
                        onRetryMessage={onRetryMessage}
                        onEditMessage={onEditMessage}
                        onEditStart={onEditStart}
                        onBranchMessage={onBranchMessage}
                        onRollbackMessage={onRollbackMessage}
                      />
                    ))}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton className="bottom-32" />
              </MessageScroller>
            </MessageScrollerProvider>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* Scroll-up paging for the newest-first transcript. Near the top it asks
   for the next older page, and when that page lands above the rows on
   screen it moves the scroll position down by exactly the height added,
   so what the reader was looking at stays put. */
function useLoadOlderOnScrollUp(
  viewport: HTMLDivElement | null,
  messages: ChatMessage[] | undefined,
  older: OlderMessages | undefined,
) {
  const olderRef = useRef(older);
  const firstId = messages?.[0]?.id;
  const firstIdRef = useRef(firstId);
  useEffect(() => {
    olderRef.current = older;
    firstIdRef.current = firstId;
  }, [older, firstId]);
  const anchorRef = useRef<{
    height: number;
    top: number;
    firstId: string | undefined;
  } | null>(null);

  useEffect(() => {
    if (!viewport) return;
    let armed = false;
    const timer = setTimeout(() => {
      armed = true;
    }, OLDER_ARM_DELAY_MS);
    const onScroll = () => {
      const current = olderRef.current;
      if (!armed || !current?.hasOlder || current.loadingOlder) return;
      if (anchorRef.current || viewport.scrollTop > OLDER_PREFETCH_PX) return;
      anchorRef.current = {
        height: viewport.scrollHeight,
        top: viewport.scrollTop,
        firstId: firstIdRef.current,
      };
      current.loadOlder();
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      viewport.removeEventListener("scroll", onScroll);
    };
  }, [viewport]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor || !viewport || firstId === anchor.firstId) return;
    /* scrollTo rather than assigning scrollTop: same instant jump, and the
       hook doesn't write to its argument (react-hooks/immutability). */
    viewport.scrollTo({
      top: anchor.top + (viewport.scrollHeight - anchor.height),
      behavior: "instant",
    });
    anchorRef.current = null;
  }, [firstId, viewport]);

  /* A load that ended without new rows must not block the next one. */
  const settled = !older?.loadingOlder;
  useEffect(() => {
    if (settled && anchorRef.current?.firstId === firstId) {
      anchorRef.current = null;
    }
  }, [settled, firstId]);
}

/* The routed chat isn't there for this user: a mistyped or truncated link,
   a deleted chat, or someone else's. Said plainly in the main pane; the
   sidebar and the rest of the shell stay as they are. */
export function ThreadNotFound({ onBackHome }: { onBackHome: () => void }) {
  return (
    <div
      role="status"
      className="flex h-full flex-col items-center justify-center gap-4 px-6"
    >
      <div className="flex flex-col items-center gap-1 text-center">
        <span className="text-[15px]/5 font-medium">Chat not found</span>
        <span className="text-[13px]/5 text-muted-foreground">
          This link may be mistyped, or the chat was deleted or belongs to
          another account.
        </span>
      </div>
      <button
        type="button"
        onClick={onBackHome}
        className="cursor-pointer rounded-full bg-primary px-3.5 py-2 text-[13px]/4 font-medium text-primary-foreground transition-[background-color,scale] duration-150 hover:bg-(--primary-hover) active:scale-[0.96]"
      >
        Start a new chat
      </button>
    </div>
  );
}

/* Convex queries throw into the render on failure ("Thread not found",
   network death) — this catches that for the thread face and offers a
   plain way back instead of a white screen. */
export class ThreadErrorBoundary extends Component<
  {
    children: ReactNode;
    /** Left out for an incognito chat: its address is home already. */
    onBackHome?: () => void;
  },
  { failed: boolean; codeMissing: boolean; askedAgain: boolean }
> {
  state = { failed: false, codeMissing: false, askedAgain: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, codeMissing: isChunkLoadError(error) };
  }

  /* A reload ends an incognito chat and closes a locked one, so missing code
     is asked for once more first. Missing twice, it was most likely removed
     by a deploy, and only a reload helps. */
  private retry = () => {
    const { codeMissing, askedAgain } = this.state;
    if (codeMissing && askedAgain) window.location.reload();
    else this.setState({ failed: false, askedAgain: codeMissing });
  };

  render() {
    const { children, onBackHome } = this.props;
    if (!this.state.failed) return children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-6">
        <div className="flex items-center gap-2 text-muted-foreground">
          <IconAlertTriangleFilled size={18} />
          <span className="text-[15px]/5 font-medium">
            This thread couldn&apos;t be loaded.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={this.retry}
            className="cursor-pointer rounded-full bg-primary px-3.5 py-2 text-[13px]/4 font-medium text-primary-foreground transition-[background-color,scale] duration-150 hover:bg-(--primary-hover) active:scale-[0.96]"
          >
            Try again
          </button>
          {onBackHome && (
            <button
              type="button"
              onClick={() => {
                this.setState({ failed: false });
                onBackHome();
              }}
              className="cursor-pointer rounded-full px-3.5 py-2 text-[13px]/4 font-medium text-muted-foreground transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
            >
              Back home
            </button>
          )}
        </div>
      </div>
    );
  }
}
