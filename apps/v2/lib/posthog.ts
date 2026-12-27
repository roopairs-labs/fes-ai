import type { PostHog } from "posthog-js";

import { onDemand } from "./on-demand";
import { redactCaptureResult, redactLogRecord } from "./telemetry";

const projectToken = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
const host =
  process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com";

export const analyticsEnabled = Boolean(projectToken);

export const ANALYTICS_EVENTS = {
  messageSent: "message_sent",
  messageSendFailed: "message_send_failed",
  messageQueued: "message_queued",
  messageDequeued: "message_dequeued",
  generationRetried: "generation_retried",
  generationStopped: "generation_stopped",
  messageEdited: "message_edited",
  messageQuoted: "message_quoted",
  threadBranched: "thread_branched",
  threadRolledBack: "thread_rolled_back",
  threadRenamed: "thread_renamed",
  threadTitleRegenerated: "thread_title_regenerated",
  threadDeleted: "thread_deleted",
  threadPinToggled: "thread_pin_toggled",
  threadFolderChanged: "thread_folder_changed",
  threadShared: "thread_shared",
  threadShareRevoked: "thread_share_revoked",
  /* Locked threads. Counts and outcomes only — never anything that could
     narrow down a password, a recovery key, or what's in the conversation. */
  threadLocked: "thread_locked",
  threadUnlocked: "thread_unlocked",
  threadUnlockFailed: "thread_unlock_failed",
  threadLockPasswordChanged: "thread_lock_password_changed",
  threadLockRemoved: "thread_lock_removed",
  lockedTurnSent: "locked_turn_sent",
  lockedTurnFailed: "locked_turn_failed",
  folderCreated: "folder_created",
  folderRenamed: "folder_renamed",
  folderDeleted: "folder_deleted",
  integrationSuggestionShown: "integration_suggestion_shown",
  integrationSuggestionClicked: "integration_suggestion_clicked",
  frontendPerformance: "frontend_performance",
  /* The acquisition funnel (W-155), in order:
       visitor_landed → signup_completed → first_chat_sent
         → free_limit_reached → paywall_viewed → plan_purchased
     The three missing from this list are emitted by the backend, in
     packages/backend/convex/funnel.ts — only the server knows a chat really
     landed, a gate really denied a turn, or Autumn really took the money.
     Keep the two name lists in step. */
  visitorLanded: "visitor_landed",
  signupStarted: "signup_started",
  signupCompleted: "signup_completed",
  paywallViewed: "paywall_viewed",
  checkoutStarted: "checkout_started",
} as const;

/** These say what a chat was about, so useTopicEvent sends them
 *  (lib/topic-events.ts) and captureEvent doesn't take them. */
export type TopicEvent =
  | typeof ANALYTICS_EVENTS.integrationSuggestionShown
  | typeof ANALYTICS_EVENTS.integrationSuggestionClicked;

export type AnalyticsEvent = Exclude<
  (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS],
  TopicEvent
>;

/* PostHog weighs 72 KB and nobody waits for it, so it loads once the page is
   up. What happens before that keeps its own time and address, and is sent
   when it arrives. */
const library = onDemand(async () => {
  await pageLoaded();
  const { default: posthog } = await import("posthog-js");
  posthog.init(projectToken!, {
    api_host: host,
    defaults: "2026-05-30",
    capture_exceptions: true,
    // Order handoffs ride in the hash; see lib/telemetry.ts.
    disable_capture_url_hashes: true,
    // No session replay in the private beta: its compressed buffers can
    // hold Team page links, earlier routes and order details unscrubbed.
    disable_session_recording: true,
    // The app reports a click by name, through captureEvent, so the library's
    // own click capture stays off.
    autocapture: false,
    capture_dead_clicks: false,
    // The app uses no flags, and asking for them sends the address the visit
    // started on without going through before_send.
    advanced_disable_feature_flags: true,
    before_send: (event) => redactCaptureResult(event),
    logs: { beforeSend: redactLogRecord },
  });
  for (const kind of ERROR_EVENTS) window.removeEventListener(kind, keepError);
  return posthog;
});

function pageLoaded(): Promise<void> {
  return new Promise((resolve) => {
    if (document.readyState === "complete") resolve();
    else window.addEventListener("load", () => resolve(), { once: true });
  });
}

/** Calls `report` with PostHog, now or as soon as it's in, in the order asked.
 *  Does nothing without a project token. */
export function withPostHog(report: (posthog: PostHog) => void) {
  if (!projectToken) return;
  const posthog = library.current();
  if (!posthog) {
    library.load().then(report).catch(() => {});
    return;
  }
  try {
    report(posthog);
  } catch {
    // Analytics must never affect the interaction that emitted the event.
  }
}

/** The page someone is on, under the names PostHog gives it. */
function currentPage() {
  return {
    $current_url: location.href.split("#")[0],
    $host: location.host,
    $pathname: location.pathname,
  };
}

/* PostHog watches for errors itself once it's in. One from before that waits
   for it here. A page that keeps failing sends only the first few. */
const ERROR_EVENTS = ["error", "unhandledrejection"] as const;
const MOST_EARLY_ERRORS = 10;
let earlyErrors = 0;

function keepError(event: ErrorEvent | PromiseRejectionEvent) {
  if (++earlyErrors > MOST_EARLY_ERRORS) return;
  const page = currentPage();
  const error = "reason" in event ? event.reason : (event.error ?? event.message);
  withPostHog((posthog) => posthog.captureException(error, page));
}

export function initializePostHog() {
  if (!projectToken) return;
  for (const kind of ERROR_EVENTS) window.addEventListener(kind, keepError);
  const landing = currentPage();
  const timestamp = new Date();
  withPostHog((posthog) => {
    // PostHog counts the page it finds, and someone quick has moved on by then.
    if (location.pathname !== landing.$pathname) {
      posthog.capture("$pageview", landing, { timestamp });
    }
  });
}

export function captureEvent(
  event: AnalyticsEvent,
  properties?: Record<string, unknown>,
) {
  if (!projectToken) return;
  if (library.current()) {
    withPostHog((posthog) => posthog.capture(event, properties));
    return;
  }
  const page = currentPage();
  const timestamp = new Date();
  withPostHog((posthog) =>
    posthog.capture(event, { ...page, ...properties }, { timestamp }),
  );
}

/* Surfaces that mount more than once per visit — a paywall the user opens,
   backs out of and opens again, a message list that remounts on every thread
   swap — would otherwise report the same sighting several times. `key` is
   whatever makes two sightings the same one; the ledger lives for the page. */
const capturedOnce = new Set<string>();

export function captureEventOnce(
  key: string,
  event: AnalyticsEvent,
  properties?: Record<string, unknown>,
) {
  if (capturedOnce.has(key)) return;
  capturedOnce.add(key);
  captureEvent(event, properties);
}
