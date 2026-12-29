"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useAuth } from "@clerk/nextjs";
import { useConvexAuth } from "convex/react";
import { ConvexError } from "convex/values";
import { AnimatePresence, motion } from "motion/react";

import { closeArtifactPanel } from "@/lib/artifact-panel";
import { lockedSendImages, type AttachmentUpload } from "@/lib/attachments";
import {
  clearSentDraft,
  composerInstanceKey,
  currentPath,
  type DraftCapture,
  isDraftCapture,
  setComposerDraft,
  setComposerDraftScope,
  setLockedComposerDraft,
} from "@/lib/composer-draft";
import { chatFaceOffersSetup } from "@/lib/module-preferences";
import {
  finishComposerPrefill,
  stashComposerPrefill,
  takeComposerPrefill,
} from "@/lib/composer-prefill";
import { registerQuoteInsert } from "@/lib/composer-ingest";
import type { EditedTags } from "@/lib/edited-tags";
import { isStarter } from "@/lib/fes-starters";
import { claimSharedText } from "@/lib/share-target";
import {
  useIncognitoActions,
  useIncognitoState,
} from "@/lib/incognito";
import { errorText } from "@/lib/integrations-data";
import {
  forgetKey,
  keySessionOf,
  readKey,
  useIsThreadOpen,
  useKeySession,
} from "@/lib/locked/keyring";
import { requestLock, requestUnlock } from "@/lib/locked/lock-dialogs";
import { useKnownLocked } from "@/lib/locked/locked-ids";
import { useSuppressReplay } from "@/lib/replay-guard";
import { useLockedMessageActions } from "@/lib/locked/use-locked-thread";
import { useQueueActions, useQueuedMessages } from "@/lib/message-queue";
import {
  computeIsGenerating,
  useMessageActions,
  useThreadTranscript,
  type ChatMessage,
} from "@/lib/messages";
import { useModelPref } from "@/lib/model-pref";
import type { DefaultModel } from "@/lib/models";
import { EASE_OUT, pinRasterPath, SHED_BLUR } from "@/lib/motion";
import { OpenChat } from "@/lib/open-chat";
import { overlayOpen } from "@/lib/open-overlay";
import {
  findPendingQuestion,
  type QuestionAnswer,
  type QuestionSpec,
} from "@/lib/questions";
import { runMutation as run, showToast } from "@/lib/toasts";
import { uploadErrorMessage } from "@/lib/upload-errors";
import { cn } from "@/lib/utils";
import { useView } from "@/lib/view";
import { TopicEvents } from "@/lib/topic-events";
import { useThreadActions, useThreadExists, type ThreadSummary } from "@/lib/threads";
import { ChatComposer } from "./chat-composer";
import type {
  ComposerActions,
  ComposerGates,
  ComposerMentions,
} from "./composer";
import { HomeFooter } from "./home-footer";
import { HomeGreeting, HomeSuggestions } from "./home-intro";
import { ModuleSetupOffer } from "./module-setup/module-setup-offer";
import { IncognitoToggle } from "./incognito-toggle";
import { LeaveIncognito } from "./leave-incognito";
import { QuoteSelectionPopover } from "./quote-selection";
import { ThreadPrefetcher } from "./thread-prefetcher";
import { LockedGate } from "./locked/locked-gate";
import { LockedThread } from "./locked/locked-thread";
import type { QueuedTurn } from "./composer-queue";
import { ArtifactPanel } from "./thread/artifacts/artifact-panel";
import { SectionErrorBoundary } from "./errors/section-error-boundary";
import { ThreadToolbar } from "./thread/thread-toolbar";
import { AgentPicker } from "./agents/agent-picker";
import { setNextChatAgent, useChatAgent } from "@/lib/agents";
import {
  messageRows,
  ThreadErrorBoundary,
  ThreadNotFound,
  ThreadView,
} from "./thread/thread-view";
import {
  chatSubmitBlock,
  mayOpenSentThread,
  showComposerFor,
  threadRouteState,
} from "@/lib/thread-route";
import { ComposerStatusPills } from "./system-status";
import {
  LOCKED_HISTORY_LOADING,
  LOCKED_SESSION_CHANGED,
  lockedSendHistory,
  type ReportedTranscript,
} from "@/lib/locked/send-history";
import {
  type ComposerPlace,
  GENERIC_EDIT_FAILURE,
  lockedDraftAfterFailedSend,
  sendFailureMessage,
} from "@/lib/send-errors";

/* The chat face: home and thread share it, and the composer is the one
   element that never remounts between them — a dock overlay holds it
   centered on home (greeting above, starters below) and glides it to the
   bottom edge when a thread opens, where it floats over the transcript. */

/* The dock glide: calm and springy, settling without a wobble. */
const DOCK_SPRING = {
  type: "spring",
  stiffness: 380,
  damping: 38,
  mass: 0.9,
} as const;

const TRIM_FADE = {
  initial: { opacity: 0, y: 10, filter: "blur(4px)" },
  animate: { opacity: 1, y: 0, filter: "blur(0px)", transitionEnd: SHED_BLUR },
  exit: { opacity: 0, filter: "blur(4px)" },
  transition: { duration: 0.16, ease: EASE_OUT },
} as const;

/* The toolbar's entrance is a plain fade — its pills carry backdrop
   blurs, and Chromium refuses to render a descendant backdrop-filter
   under an ancestor holding any filter, even blur(0). */
const TOOLBAR_FADE = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.16, ease: EASE_OUT },
} as const;

/* Hopping threads: the old transcript crossfades out while the new one
   fades in. Opacity only — a 6px blur across a full transcript pane was
   the single most expensive animation in the app, and at that area the
   radius barely read. */
const THREAD_SWAP = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.2, ease: EASE_OUT },
} as const;

/** The draft a send captured as it started (before any upload wait). A
 *  caller that captured nothing gets a capture that clears nothing, opens
 *  nothing and names no locked session (a locked send is refused); it is
 *  never taken late, where it could belong to another chat. */
const NOTHING_CAPTURED: DraftCapture = Object.freeze({
  scope: null,
  version: -1,
  path: null,
  fromDraft: false,
});
function dispatchCapture(captured: unknown): DraftCapture {
  return isDraftCapture(captured) ? captured : NOTHING_CAPTURED;
}

export function ChatView({
  activeThread: addressThread,
}: {
  /** undefined while unknown, null when the routed chat doesn't exist for
   *  this user (see useThreadSummary). */
  activeThread?: ThreadSummary | null;
}) {
  const { threadId: addressThreadId, openThread, openHome } = useView();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const actions = useMessageActions();
  const queueActions = useQueueActions();
  const threadActions = useThreadActions();

  /* Incognito drives the chat off an ephemeral in-memory thread id — the
     URL stays on "/" so nothing routes to (or bookmarks) a thread that's
     about to be deleted. */
  const incognito = useIncognitoState();
  /* An incognito chat stays on screen until its question is answered
     (leave-incognito.tsx), so an address that leads away doesn't count yet. */
  const routeThreadId = incognito.enabled ? null : addressThreadId;
  const activeThread = incognito.enabled ? undefined : addressThread;
  const { start: startIncognito } = useIncognitoActions();
  const threadId = incognito.enabled ? incognito.threadId : routeThreadId;
  /* A routed id can be a typo, a truncated link, a deleted chat or another
     account's: "missing" shows a not-found pane. Thread-scoped queries that
     sit outside the transcript's error boundary wait until the chat is
     known to exist, so an id like that never reaches them. */
  const routeExists = useThreadExists(
    incognito.enabled ? null : routeThreadId,
    isAuthenticated,
  );
  const routeState = incognito.enabled
    ? "none"
    : threadRouteState(
        routeThreadId,
        routeExists,
        typeof window === "undefined" ? undefined : window.location.pathname,
      );
  const threadMissing = routeState === "missing";
  const threadKnown = routeState === "none" || routeState === "found";

  /* Locked threads take an entirely separate path: the transcript is sealed
     in the database and opened here, and the reply is generated by this tab
     rather than by the deployment. See lib/locked/use-locked-thread.ts. */
  const lockedActions = useLockedMessageActions();
  /* On a reload the listing lands after the transcript does, so until it
     arrives the only thing that knows this thread is locked is what the
     last visit wrote down. Without it the chat face spends a frame
     believing it's an ordinary thread — long enough to paint the cached
     transcript in the clear. Once the listing is here it is the authority,
     including when it says a thread is no longer locked. */
  const knownLocked = useKnownLocked(threadId);
  const isLocked = activeThread ? activeThread.locked === true : knownLocked;
  const lockIsOpen = useIsThreadOpen(isLocked ? threadId : null);
  /* Where the composer is right now: the only chat it listens to
     (handleMessages), and for a locked send that fails after the user moved
     on (lockedDraftAfterFailedSend). A layout effect, so it's set before the
     chat on screen first reports. */
  const { userId: signedInUserId } = useAuth();
  const composerPlaceRef = useRef<ComposerPlace>({ threadId: null, userId: null });
  useLayoutEffect(() => {
    composerPlaceRef.current = { threadId, userId: signedInUserId };
  }, [threadId, signedInUserId]);
  /* A locked chat's draft lives in its own slot, scoped to this user, this
     chat and this unlock (lib/composer-draft.ts): leaving the chat, a
     relock, signing out or this face unmounting wipes it, so locked text
     never shows in another chat's composer. Set before paint. */
  const keySession = useKeySession(isLocked ? threadId : null);
  const lockedScopeThread = isLocked && threadId ? threadId : null;
  const draftScope = lockedScopeThread
    ? { userId: signedInUserId ?? "", threadId: lockedScopeThread, session: keySession }
    : null;
  /* The composer remounts per locked session, so a pending big paste or
     picked attachments never cross between a locked chat and anywhere
     else (composerInstanceKey). Ordinary chats share one instance. */
  const composerKey = composerInstanceKey(draftScope);
  useLayoutEffect(() => {
    setComposerDraftScope(
      lockedScopeThread
        ? { userId: signedInUserId ?? "", threadId: lockedScopeThread, session: keySession }
        : null,
    );
  }, [lockedScopeThread, signedInUserId, keySession]);
  useLayoutEffect(
    () => () => {
      setComposerDraftScope(null);
      composerPlaceRef.current = { threadId: null, userId: null };
    },
    [],
  );
  /* Who answers: the chat's agent, or on home the pick for the next chat.
     Locked chats run in this tab with no server tools, so no agents there. */
  const chatAgent = useChatAgent(threadId, !isLocked && threadKnown);
  /* Session replay records the DOM, so a locked chat on screen is a locked
     chat in a recording — the transcript, and the password on its way into
     the composer. Held off for the whole visit to the thread, not just
     while it's unlocked: recording has to stop before the password is
     typed, not after. */
  useSuppressReplay(isLocked);

  /* The draft rides lib/composer-draft's store, not state up here: only the
     pill subscribes, so a keystroke never reconciles the transcript (or
     re-measures the dock's layout projection) behind it. This face is a
     writer only. */
  const [model, setModel] = useModelPref();
  /* A tall composer face (the question form) must push the transcript up,
     not float over it: an observer on the dock publishes its height as
     --dock-clearance on the chat column (the transcript's bottom pad
     reads it), and while the pill is growing, a viewport already reading
     the live edge stays glued to it — the last turn rides up on the same
     spring the capsule grows on. Direct DOM on purpose: the observer
     fires every frame of the height spring, and a setState here would
     re-render the whole thread per frame. */
  const columnRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const column = columnRef.current;
    const dock = dockRef.current;
    if (!column || !dock) return;
    let previous = 0;
    const observer = new ResizeObserver(() => {
      const clearance = Math.round(dock.offsetHeight) + 12;
      const delta = clearance - previous;
      if (delta === 0) return;
      previous = clearance;
      column.style.setProperty("--dock-clearance", `${clearance}px`);
      if (delta < 0) return;
      const viewport = column.querySelector<HTMLElement>(
        '[data-slot="message-scroller-viewport"]',
      );
      if (!viewport) return;
      /* distance already includes the padding we just added, so
         subtracting the delta asks "was the reader at the edge before
         this frame?" — mid-history stays exactly where it is. */
      const distance =
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      if (distance - delta <= 128) {
        viewport.scrollTop = viewport.scrollHeight;
      }
    });
    observer.observe(dock);
    return () => observer.disconnect();
  }, []);
  /* The preference setter only closes over React state + the storage key.
     Freeze one instance so streamed message reports keep a stable callback. */
  const setModelRef = useRef(setModel);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  /* The thread face reports its messages up so the composer can wear its
     Stop button and adopt that thread's newest model. Refs absorb streamed
     chunks; state only flips for generation state or a genuinely new model.
     The message ref remembers which thread it's for, so a stale report from
     an exiting face can never stop the wrong reply. */
  /* `messages` stays undefined while the thread is still loading (or a
     locked one is still being decrypted): a locked send must tell that
     apart from an empty thread (lib/locked/send-history.ts). */
  const messagesRef = useRef<ReportedTranscript>({
    threadId: "",
    messages: [],
  });
  const [isGenerating, setIsGenerating] = useState(false);
  /* The newest unanswered askUserQuestion form, if the thread's latest
     reply raised one — the composer morphs into it. Keyed by message so
     re-renders (and streamed phase patches) never reset the form, and by
     stream because a retry asks a new question in the same message. */
  const [pendingQuestion, setPendingQuestion] = useState<{
    key: string;
    threadId: string;
    messageId: string;
    questions: QuestionSpec[];
  } | null>(null);
  const adoptedThreadModelRef = useRef<{
    threadId: string;
    model?: string;
  }>({ threadId: "" });
  /* Only the open chat is listened to. One you leave stays mounted while it
     fades out, and its reply can still start or end in that time. Each chat
     gets a handler of its own, so one you come back to before it's gone
     reports again. */
  const handleMessages = useCallback(
    (forThreadId: string, messages: ChatMessage[] | undefined) => {
      if (composerPlaceRef.current.threadId !== threadId) return;
      messagesRef.current = { threadId: forThreadId, messages };
      const generating = computeIsGenerating(messages);
      setIsGenerating((current) =>
        current === generating ? current : generating,
      );
      const question = findPendingQuestion(messages);
      setPendingQuestion((current) => {
        const next = question
          ? {
              key: `${forThreadId}:${question.messageId}:${question.streamId ?? ""}`,
              threadId: forThreadId,
              messageId: question.messageId,
              questions: question.questions,
            }
          : null;
        if ((current?.key ?? null) === (next?.key ?? null)) return current;
        return next;
      });
      let model: string | undefined;
      for (let index = (messages?.length ?? 0) - 1; index >= 0; index -= 1) {
        const message = messages?.[index];
        if (message?.role === "assistant" && message.model) {
          /* A reply that moved for want of money leaves the chat's pick. */
          model = message.switched?.picked ?? message.model;
          break;
        }
      }
      const adopted = adoptedThreadModelRef.current;
      if (adopted.threadId === forThreadId && adopted.model === model) return;
      adoptedThreadModelRef.current = { threadId: forThreadId, model };
      /* Wearing a thread's model isn't picking one — it rides the composer
         for this visit, then reads back as Auto (lib/model-pref.ts). */
      if (model) setModelRef.current(model, { explicit: false });
    },
    [threadId],
  );

  /* Type anywhere, land in the composer: focusing during keydown makes
     the browser deliver the keystroke to the textarea itself. Stays out
     of the way whenever a real input has focus (model search, ⌘K modal),
     any popup or dialog is up, or a focused button is being activated
     with space. A form keeps its keys too: when FES AI asks something, the
     composer takes a moment to go, and focus put in it then would be lost. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (event.key.length !== 1) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable) ||
        active?.closest("form")
      )
        return;
      if (
        event.key === " " &&
        (active instanceof HTMLButtonElement ||
          active instanceof HTMLAnchorElement)
      )
        return;
      if (overlayOpen()) return;
      /* This face can be the shell's hidden side (settings open) — never
         steal keystrokes into an invisible composer. */
      const composer = composerRef.current;
      if (!composer || !composer.checkVisibility()) return;
      composer.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /* A home starter chip sends at once, through the composer's own funnel
     (model, search and thinking gates included). */
  const composerActions = useRef<ComposerActions | null>(null);
  const sendStarter = (prompt: string) => composerActions.current?.send(prompt);

  /* The marketing composer stashes its draft before navigating home. Read it
     only after hydration, clear it atomically, then focus the real textarea. */
  useEffect(() => {
    /* Arriving from the OS share sheet looks like any other cold load,
       just with the shared item hanging off the URL — fold it into the
       same one-shot handoff rather than inventing a second one. */
    const shared = claimSharedText();
    if (shared) stashComposerPrefill(shared);
    const prompt = takeComposerPrefill();
    if (!prompt) return;
    let focusFrame = 0;
    const fillFrame = requestAnimationFrame(() => {
      setComposerDraft(prompt);
      finishComposerPrefill(prompt);
      focusFrame = requestAnimationFrame(() => {
        const el = composerRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    });
    return () => {
      cancelAnimationFrame(fillFrame);
      cancelAnimationFrame(focusFrame);
    };
  }, []);

  const submit = async (
    text: string,
    model: string,
    attachments: AttachmentUpload[],
    gates: ComposerGates,
    mentions: ComposerMentions,
    /** The draft as Send was pressed (ChatComposer captureDraft). */
    draftAtDispatch?: unknown,
  ) => {
    /* Taken with the text as Send was pressed, before any wait: the draft
       slot and version, and the page (a new chat opens only if the user is
       still there when it lands, mayOpenSentThread). */
    const capture = dispatchCapture(draftAtDispatch);
    if (!isAuthenticated) {
      showToast("Sign in to start chatting");
      throw new Error("Not signed in");
    }
    /* A quick first message can beat home's idle warm-up (app-shell.tsx):
       fetch what draws the chat while the message is on its way. */
    messageRows.warm();
    /* Never post to a routed id that is missing or not yet confirmed.
       Throwing keeps the composer's draft for when it can go. */
    const blocked = chatSubmitBlock(routeState);
    if (blocked) {
      showToast(
        blocked === "loading"
          ? "This chat is still loading. Try again in a moment."
          : "This chat isn't available.",
      );
      throw new Error(`Chat ${blocked}`);
    }

    /* A locked thread never touches sendUserMessage: the prompt is sealed
       here, and the reply is streamed by this tab. The turn's promise runs
       past this function on purpose — send() is what unblocks the composer,
       and the transcript follows the live buffer from there. */
    if (isLocked && threadId) {
      /* No key in this tab, nothing to seal with. Ask for it rather than
         letting the send fail somewhere the user can't see why. */
      if (!lockIsOpen) {
        requestUnlock(threadId);
        throw new Error("Locked");
      }
      /* The whole history, opened, or no send: until it has loaded the
         draft stays put and the user is told to wait. */
      const history = lockedSendHistory(messagesRef.current, threadId);
      if (history === null) {
        showToast(LOCKED_HISTORY_LOADING);
        throw new Error("Locked transcript still loading");
      }
      /* The unlock the text was typed in, taken as Send was pressed. If the
         chat was relocked or unlocked again since (an image still reading
         meanwhile), this is a stale send: refuse it honestly, and keep
         whatever is in the box now. */
      const sentScope = capture.scope;
      if (
        !sentScope ||
        sentScope.threadId !== threadId ||
        sentScope.session === null ||
        keySessionOf(threadId) !== sentScope.session
      ) {
        /* The old text comes back only into the exact unlock it was typed
           in (same user, chat and unlock session), into an empty box. A
           relock ended that session: its plaintext is dropped, never
           restored into a newer unlock. */
        if (sentScope) {
          const sentFrom: ComposerPlace = { threadId, userId: signedInUserId };
          setLockedComposerDraft(
            sentScope,
            (current) =>
              lockedDraftAfterFailedSend({
                current,
                sent: text,
                from: sentFrom,
                now: composerPlaceRef.current,
                stillUnlocked: readKey(threadId) !== null,
              }) ?? current,
          );
        }
        showToast(LOCKED_SESSION_CHANGED);
        throw new Error("Locked session changed");
      }
      try {
        /* Images only: anything else is refused, never dropped. */
        const images = lockedSendImages(attachments);
        await lockedActions.send({
          threadId,
          text,
          model,
          thinking: gates.thinking !== "none",
          history,
          session: sentScope.session,
          ...(images.length > 0 ? { images } : {}),
        });
      } catch (error) {
        /* Nothing was cleared, so the text is still in the box. */
        showToast(errorText(error, "That message didn't send. Try again?"));
        throw error;
      }
      /* Cleared only if it is still this unlock and nothing was typed since
         Send was pressed (lib/composer-draft.ts). */
      clearSentDraft(capture);
      return;
    }

    /* The draft clears only if it is still this send's (lib/composer-draft.ts):
       a slow send must not wipe what the user typed since, or a locked
       chat's draft they moved to. */
    try {
      const send = () => actions.send({
        threadId: threadId ?? undefined,
        text,
        /* An answer to a form comes through here too, and isn't the draft. */
        typed: capture.fromDraft || isStarter(text),
        model,
        attachments,
        search: gates.search,
        thinking: gates.thinking,
        incognito: incognito.enabled,
        integrations: mentions.integrations,
        skills: mentions.skills,
        ...(!threadId && chatAgent.agentKey
          ? { agentId: chatAgent.agentKey }
          : {}),
      });
      /* Incognito never navigates — the thread id latches into the store
         and the URL keeps pretending nothing happened. */
      let targetThreadId: string | null = null;
      if (incognito.enabled && !threadId) await startIncognito(send);
      else targetThreadId = await send();
      clearSentDraft(capture);
      /* The pick belonged to this new chat; the next one starts plain. */
      if (!threadId) setNextChatAgent(null);
      if (targetThreadId && !threadId && mayOpenSentThread(capture.path, currentPath())) {
        openThread(targetThreadId);
      }
    } catch (error) {
      // An upload or deliberate refusal (too long, empty) says why; retrying
      // won't help.
      showToast(uploadErrorMessage(error) ?? sendFailureMessage(error));
      throw error;
    }
  };

  /* Typed while the reply was still writing: parked server-side, sent the
     moment the reply settles (lib/message-queue.ts). Only a thread the
     deployment writes replies for can hold one — a locked chat's replies
     come from this tab, so its draft just waits in the box. The stack is
     read here, not in the transcript: it's the composer's to wear. */
  const canQueue =
    threadId !== null && !isLocked && isAuthenticated && threadKnown;
  const queued = useQueuedMessages(threadId, canQueue);
  const dequeue = useCallback(
    (item: QueuedTurn) => run(queueActions.dequeue(item.id)),
    [queueActions],
  );
  const queue = async (
    text: string,
    model: string,
    attachments: AttachmentUpload[],
    gates: ComposerGates,
    mentions: ComposerMentions,
    draftAtDispatch?: unknown,
  ) => {
    if (!threadId) return;
    const capture = dispatchCapture(draftAtDispatch);
    try {
      await queueActions.queue({
        threadId,
        text,
        typed: capture.fromDraft,
        model,
        attachments,
        search: gates.search,
        thinking: gates.thinking,
        integrations: mentions.integrations,
        skills: mentions.skills,
      });
      clearSentDraft(capture);
    } catch (error) {
      showToast(
        uploadErrorMessage(error) ??
          (error instanceof ConvexError && typeof error.data === "string"
            ? error.data
            : "That message didn't queue. Try again?"),
      );
      throw error;
    }
  };

  /* The form belongs to the open thread only — a stale question from a
     previous thread must never morph this one's composer. */
  const composerQuestion =
    pendingQuestion && pendingQuestion.threadId === threadId
      ? { key: pendingQuestion.key, questions: pendingQuestion.questions }
      : null;

  /* Settle the phase after the answers sent. Best-effort: the follow-up
     message is already on its way, and the card falls back to "answered
     in their own words" if this write loses a race. */
  const recordQuestionAnswers = (answers: QuestionAnswer[]) => {
    if (!pendingQuestion) return;
    void actions
      .answerQuestion(
        pendingQuestion.threadId,
        pendingQuestion.messageId,
        answers,
      )
      .catch(() => {});
  };

  const stop = () => {
    if (!threadId || messagesRef.current.threadId !== threadId) return;
    if (isLocked) {
      // The turn's own promise settles the row with whatever painted.
      lockedActions.stop(messagesRef.current.messages ?? []);
      return;
    }
    const promise = actions.stopAssistant(
      threadId,
      messagesRef.current.messages ?? [],
    );
    if (promise) run(promise);
  };

  const inThread = threadId !== null;
  /* The toolbar (files/share) belongs to routed threads only; the ghost
     toggle owns the same corner everywhere else. */
  const inRoutedThread = routeThreadId !== null;
  /* Both keep pills in the top-right corner of a chat, so its transcript
     starts below them and no row or button ever scrolls underneath. A
     locked chat has none (thread-toolbar.tsx). */
  const hasPills = inThread && !isLocked;

  /* Hopping threads (or heading home) drops the artifact panel — it
     belongs to the conversation that opened it. So does locking the chat,
     by hand or on its own: the panel would keep showing what the lock hides.
     Before the chat's own effects, or it would shut what they just opened. */
  useLayoutEffect(() => {
    closeArtifactPanel();
  }, [threadId, isLocked, lockIsOpen]);

  /* The document panel's "Add to chat" lands its quoted selection here —
     appended to whatever's drafted, with the composer focused to reply. */
  useEffect(() => {
    registerQuoteInsert((quote) => {
      const inserted = quote.trimEnd();
      setComposerDraft((current) =>
        current.trim().length > 0
          ? `${current.trimEnd()}\n\n${inserted}\n\n`
          : `${inserted}\n\n`,
      );
      requestAnimationFrame(() => {
        const el = composerRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
      return true;
    });
    return () => registerQuoteInsert(null);
  }, []);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <QuoteSelectionPopover />
      <LeaveIncognito to={addressThreadId} />
      <div
        ref={columnRef}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col",
          !inThread && !incognito.enabled && "home-setup-column",
        )}
      >
        {/* The transcript lives behind the dock; keyed by thread so hopping
          between chats swaps cleanly (and the error boundary resets). */}
        <div
          className={cn(
            "chat-transcript relative min-h-0 flex-1",
            hasPills && "pt-[calc(3rem+env(safe-area-inset-top))]",
          )}
        >
          {/* Rows dissolve as they reach the strip that holds the pills. */}
          {hasPills && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-[calc(3rem+env(safe-area-inset-top))] z-1 h-3 bg-linear-to-b from-surface to-transparent"
            />
          )}
          <AnimatePresence mode="popLayout" initial={false}>
            {inThread && (
              <motion.div
                key={threadId}
                {...THREAD_SWAP}
                className="h-full min-h-0"
              >
                <OpenChat>
                  {threadMissing ? (
                    <ThreadNotFound onBackHome={openHome} />
                  ) : (
                    <ThreadErrorBoundary
                      onBackHome={incognito.enabled ? undefined : openHome}
                    >
                      {isLocked ? (
                        <LockedThread
                          key={threadId}
                          threadId={threadId}
                          onMessages={handleMessages}
                        />
                      ) : (
                        <LiveThread
                          key={threadId}
                          threadId={threadId}
                          onMessages={handleMessages}
                          authReady={!isLoading}
                          isAuthenticated={isAuthenticated}
                          ephemeral={incognito.enabled}
                          compaction={activeThread ?? undefined}
                        />
                      )}
                    </ThreadErrorBoundary>
                  )}
                </OpenChat>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* The toolbar sits in the strip above the transcript: files and
          sharing for the open thread. */}
        <AnimatePresence initial={false}>
          {inRoutedThread && isAuthenticated && threadKnown && (
            <motion.div
              key="thread-toolbar"
              {...TOOLBAR_FADE}
              className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 z-10"
            >
              <SectionErrorBoundary label="Thread toolbar" variant="compact" resetKey={routeThreadId}>
                <ThreadToolbar threadId={routeThreadId} locked={isLocked} />
              </SectionErrorBoundary>
            </motion.div>
          )}
        </AnimatePresence>

        {/* The ghost toggle holds the toolbar's corner on home and all
          through an incognito chat — same fade, for the same backdrop
          reason. */}
        <AnimatePresence initial={false}>
          {!inRoutedThread && (
            <motion.div
              key="incognito-toggle"
              {...TOOLBAR_FADE}
              className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 z-10"
            >
              <IncognitoToggle />
            </motion.div>
          )}
        </AnimatePresence>

        {/* The dock overlays both faces: centered on home and floating above
          the transcript's bottom edge in a thread. Only its children catch
          pointers, so the transcript remains scrollable around it. */}
        <div
          className={cn(
            "chat-dock pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col justify-end px-3 md:px-6",
            !inThread && "top-0 justify-center pb-16",
          )}
        >
          <div className="mx-auto w-full max-w-2xl">
            <AnimatePresence mode="popLayout" initial={false}>
              {!inThread && (
                <motion.div key="greeting" {...TRIM_FADE}>
                  <HomeGreeting />
                </motion.div>
              )}
            </AnimatePresence>
            <SectionErrorBoundary label="Composer status" variant="compact" fallbackClassName="mb-1.5 ml-auto flex w-fit">
              <ComposerStatusPills />
            </SectionErrorBoundary>
            <motion.div
              ref={dockRef}
              layout="position"
              transition={DOCK_SPRING}
              transformTemplate={pinRasterPath}
              className={cn(
                "pointer-events-auto",
                /* The tab bar below the pane owns the home indicator's strip
                     now, so this only needs air between itself and the bar. */
                inThread && "pb-4",
              )}
            >
              {showComposerFor(routeState) && (
                <ChatComposer
                  key={composerKey}
                  onSubmit={submit}
                  model={model}
                  onModelChange={setModel}
                  accessory={
                    isAuthenticated && !isLocked ? (
                      <AgentPicker
                        value={chatAgent.agentKey}
                        onChange={chatAgent.setAgentKey}
                      />
                    ) : undefined
                  }
                  textareaRef={composerRef}
                  floating={inThread}
                  isGenerating={inThread && isGenerating}
                  onStop={stop}
                  onQueue={canQueue ? queue : undefined}
                  queued={queued}
                  onDequeue={dequeue}
                  compactionStatus={activeThread?.compactionStatus}
                  onCompact={
                    threadId && !incognito.enabled && !isLocked
                      ? () =>
                          run(
                            threadActions.compact(
                              threadId as ThreadSummary["id"],
                            ),
                          )
                      : undefined
                  }
                  /* `/lock` reaches home (start a locked chat) and any ordinary
                     thread (convert this one). An incognito chat is already
                     ephemeral, so locking it would only take things away. */
                  onLock={
                    incognito.enabled || isLocked
                      ? undefined
                      : () => requestLock(routeThreadId ?? undefined)
                  }
                  isLocked={isLocked}
                  onRelock={
                    isLocked && threadId && lockIsOpen
                      ? () => forgetKey(threadId)
                      : undefined
                  }
                  placeholder={
                    isLocked
                      ? lockIsOpen
                        ? "Ask anything (locked chat)"
                        : "Unlock this chat to keep going"
                      : incognito.enabled
                        ? "Ask incognito"
                        : undefined
                  }
                  question={composerQuestion}
                  onQuestionAnswered={recordQuestionAnswers}
                  actionsRef={composerActions}
                />
              )}
            </motion.div>
            <AnimatePresence mode="popLayout" initial={false}>
              {/* Incognito trims the starters — the mode reads as a bare
                  room on purpose. */}
              {!inThread && !incognito.enabled && (
                <motion.div
                  key="suggestions"
                  {...TRIM_FADE}
                  className="pointer-events-auto"
                >
                  {/* Signed-in members who never picked their menu get
                      one quiet chip here; it never stands in the composer's
                      way and is gone for good once they choose. */}
                  {chatFaceOffersSetup({
                    inThread,
                    incognito: incognito.enabled,
                    signedIn: isAuthenticated,
                  }) && (
                    <SectionErrorBoundary label="Menu setup" variant="compact">
                      <ModuleSetupOffer />
                    </SectionErrorBoundary>
                  )}
                  <SectionErrorBoundary label="Suggestions" variant="compact">
                    <HomeSuggestions onPick={sendStarter} />
                  </SectionErrorBoundary>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
        {!inThread && (
          <div className="chat-home-footer pointer-events-auto absolute inset-x-0 bottom-0 z-10 hidden md:block">
            <HomeFooter />
          </div>
        )}
      </div>

      {/* The artifact side panel: squeezes the whole chat column (dock and
          all) aside on desktop, covers it on narrow screens. */}
      <SectionErrorBoundary label="This panel" variant="inline">
        <ArtifactPanel />
      </SectionErrorBoundary>

      {/* Invisible: warms the latest threads' transcripts for instant hops. */}
      <SectionErrorBoundary label="Prefetch" variant="silent">
        <ThreadPrefetcher />
      </SectionErrorBoundary>
    </div>
  );
}

/* The data-wired transcript for one thread. Separate component so the
   Convex subscription (which can throw) lives under the error boundary,
   and so its per-chunk re-renders never touch the composer above.

   Memoized for the other direction: every prop here is stable, and the
   transcript's own data arrives through the subscription inside it — so the
   chat face flipping its Stop button (or latching a question) has no
   business reconciling the whole history. */
const LiveThread = memo(function LiveThread({
  threadId,
  onMessages,
  authReady,
  isAuthenticated,
  ephemeral = false,
  compaction,
}: {
  threadId: string;
  onMessages: (threadId: string, messages: ChatMessage[] | undefined) => void;
  authReady: boolean;
  isAuthenticated: boolean;
  /** Incognito: keep the transcript out of the localStorage cache. */
  ephemeral?: boolean;
  compaction?: ThreadSummary;
}) {
  const { messages, older } = useThreadTranscript(
    threadId,
    isAuthenticated,
    !ephemeral,
    compaction,
  );
  const { retryAssistant, editUserMessage, branchFromMessage, rollbackToMessage } =
    useMessageActions();
  const { openThread } = useView();

  useEffect(() => {
    onMessages(threadId, messages);
  }, [threadId, messages, onMessages]);

  /* Stable identities: the transcript's rows are memoized on their props,
     and a handler rebuilt on every streamed chunk would defeat that for
     every message in the thread. */
  const handleRetry = useCallback(
    (message: ChatMessage, onDefaultModel?: DefaultModel) =>
      run(retryAssistant(threadId, message.id, onDefaultModel)),
    [retryAssistant, threadId],
  );
  const handleEdit = useCallback(
    async (message: ChatMessage, content: string, _opened?: unknown, tags?: EditedTags) => {
      try {
        await editUserMessage(threadId, message.id, content, tags);
      } catch (error) {
        // The server's own words for a refusal ("too long to save").
        showToast(sendFailureMessage(error, GENERIC_EDIT_FAILURE));
        // Rejecting reopens the editor with the typed text (UserMessage).
        throw error;
      }
    },
    [editUserMessage, threadId],
  );
  const handleBranch = useCallback(
    (message: ChatMessage) =>
      run(
        branchFromMessage(threadId, message.id).then((newThreadId) =>
          openThread(newThreadId),
        ),
      ),
    [branchFromMessage, threadId, openThread],
  );
  const handleRollback = useCallback(
    (message: ChatMessage) => run(rollbackToMessage(threadId, message.id)),
    [rollbackToMessage, threadId],
  );
  if (authReady && !isAuthenticated) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-[15px]/5 font-medium text-muted-foreground">
        Sign in to see this chat.
      </div>
    );
  }

  /* Whether a thread is locked comes from the sidebar listing, which on a
     cold load arrives after the transcript does — so for a beat this face
     is the one rendering a locked thread. Sealed rows are the transcript
     saying so itself, and they're the earlier signal. Without this, opening
     a locked chat from a link paints a screen of base64 first. */
  if (messages?.some((message) => message.sealed)) {
    return <LockedGate threadId={threadId} />;
  }

  return (
    <TopicEvents.Provider value={!ephemeral}>
      <ThreadView
        messages={messages}
        /* The strip above already clears the pills; this only keeps the
           first message out of its fade. */
        contentClassName="pt-3"
        onRetryMessage={handleRetry}
        onEditMessage={handleEdit}
        /* No branching an incognito chat — the copy would outlive the
           original, which defeats the whole disappearing act. */
        onBranchMessage={ephemeral ? undefined : handleBranch}
        onRollbackMessage={handleRollback}
        older={older}
      />
    </TopicEvents.Provider>
  );
});
