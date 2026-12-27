"use client";

import { useSyncExternalStore } from "react";

/* The client half of a locked turn.

   A locked thread's plaintext only exists in this tab, so this tab is what
   runs the turn: it opens the transcript, POSTs it to Convex's
   /locked-stream HTTP action, paints the reply as it comes back, and seals
   the finished text before storing it. Nothing about the conversation is
   ever written down in the clear. See packages/backend/convex/lockedInference.ts
   for the other end.

   The live text is a module-level store rather than component state, for the
   same reason lib/toasts.ts is: a turn has to survive the composer
   re-rendering, the sidebar reconciling, and a hop to settings and back.
   It's keyed by the assistant message id, and every path out of a turn —
   finish, stop, error, unmount — drops its entry. */

export type LockedTurnState = {
  /** What has streamed so far, painted live. */
  text: string;
  /** Reasoning, when the thinking gate is on. Shown, never stored. */
  reasoning: string;
  /** The model has started producing text (vs. still thinking). */
  started: boolean;
};

const IDLE: LockedTurnState = { text: "", reasoning: "", started: false };

/** How long a turn may say nothing at all before this tab gives up on it.
 *  Generous: it has to cover a slow first token on a long prompt, and it is
 *  reset by every event, so it only ever fires on genuine silence. */
const SILENCE_TIMEOUT_MS = 90_000;

let turns = new Map<string, LockedTurnState>();
const listeners = new Set<() => void>();
/** One controller per live turn, so Stop can actually cut the connection.
 *  Removed on Stop or when the turn ends. */
const controllers = new Map<string, AbortController>();
/* Which attempt (its controller) owns each row's live buffer. A row id can
   outlive an attempt: a retry after the watchdog reaped a stuck one starts
   a new attempt on the same row while the old one may still be waiting on
   its token. Cleanup and painting check this, so an old attempt only ever
   touches what is its own. */
const owners = new Map<string, AbortController>();

function emit() {
  turns = new Map(turns);
  for (const listener of listeners) listener();
}

const EMPTY: ReadonlyMap<string, LockedTurnState> = new Map();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every locked turn currently painting. Empty (and stable) when none is,
 *  so a settled thread subscribes to something that never changes. */
export function useLockedTurns(): ReadonlyMap<string, LockedTurnState> {
  return useSyncExternalStore(
    subscribe,
    () => turns,
    () => EMPTY,
  );
}

/** The live text of one running turn, or null when it isn't ours to draw. */
export function useLockedTurn(
  assistantId: string | null | undefined,
): LockedTurnState | null {
  const all = useLockedTurns();
  return assistantId ? (all.get(assistantId) ?? null) : null;
}

function patch(assistantId: string, next: Partial<LockedTurnState>) {
  const current = turns.get(assistantId) ?? IDLE;
  turns.set(assistantId, { ...current, ...next });
  emit();
}

/** Drop a turn's live buffer. Called on every exit, including unmount.
 *  Given the attempt's controller, it only clears that attempt's own state:
 *  a newer attempt on the same row is left alone. */
export function clearLockedTurn(assistantId: string, attempt?: AbortController) {
  if (attempt && owners.get(assistantId) !== attempt) return;
  owners.delete(assistantId);
  const hadTurn = turns.delete(assistantId);
  controllers.delete(assistantId);
  if (hadTurn) emit();
}

/** One row's live state, if a turn is painting it (tests and debugging). */
export function readLockedTurn(assistantId: string): LockedTurnState | undefined {
  return turns.get(assistantId);
}

/** Cut a running turn off at whatever it has painted, and hand that back so
 *  the caller can seal it as a reply that was stopped. */
export function stopLockedTurn(assistantId: string): string {
  controllers.get(assistantId)?.abort();
  controllers.delete(assistantId);
  return turns.get(assistantId)?.text ?? "";
}

/**
 * Register a turn as running before anything is awaited (the token, the
 * policy check), so Stop pressed during that wait has a controller to
 * abort. Hand the result to runLockedTurn, which then sends nothing if it
 * was already stopped.
 */
export function beginLockedTurn(assistantId: string): AbortController {
  /* A new attempt on this row supersedes whatever older one is still
     around in this tab (say, stuck on its token): stop it. */
  owners.get(assistantId)?.abort();
  const controller = new AbortController();
  controllers.set(assistantId, controller);
  owners.set(assistantId, controller);
  patch(assistantId, { text: "", reasoning: "", started: false });
  return controller;
}

/** What raceStop resolves to when the turn was stopped first. */
export const STOPPED: unique symbol = Symbol("stopped");

/**
 * The work's result, or STOPPED the moment the signal aborts, whichever
 * comes first. A result (or failure) arriving after a stop is ignored.
 */
export function raceStop<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof STOPPED> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.resolve(STOPPED);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(STOPPED);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function isLockedTurnRunning(assistantId: string): boolean {
  return controllers.has(assistantId);
}

/* ---- the wire ------------------------------------------------------- */

/** The request ended with no reply in it. */
export const LOCKED_NO_REPLY_MESSAGE = "FES AI couldn't finish this reply. Try again.";
/** The reply had started when the request ended. */
export const LOCKED_CUT_OFF_MESSAGE =
  "The connection dropped before this reply finished. Try again.";

type TurnEvent =
  | { t: "delta"; v: string }
  | { t: "reasoning"; v: string }
  | { t: "done"; outputTokens: number; durationMs: number }
  | { t: "error"; message: string }
  /* The attempt is over elsewhere (another tab retried it, or it already
     settled). Terminal, and the caller writes nothing. */
  | { t: "settled" };

export type LockedTurnResult = {
  text: string;
  outputTokens?: number;
  durationMs?: number;
  /** Set when the turn ended badly. Text that already arrived still counts —
   *  a cut-off reply is kept, not thrown away. */
  error?: string;
  stopped?: boolean;
  /** The server said this attempt is no longer the row's: write nothing. */
  settled?: boolean;
};

/**
 * Get ready (fetch the token), then run the turn, with Stop honoured the
 * whole way: Stop during the wait settles at once as stopped, sends
 * nothing, and whatever the token wait yields later is ignored.
 */
export async function runLockedTurnWhenReady({
  assistantId,
  controller,
  acquire,
  request,
}: {
  assistantId: string;
  /** From beginLockedTurn. */
  controller: AbortController;
  /** The token; null means the session is gone. */
  acquire: () => Promise<string | null>;
  request: (token: string) => LockedTurnRequest;
}): Promise<LockedTurnResult> {
  const token = await raceStop(acquire(), controller.signal);
  if (token === STOPPED) {
    if (controllers.get(assistantId) === controller) controllers.delete(assistantId);
    return { text: "", stopped: true };
  }
  if (!token) throw new Error("Your session stopped. Sign in again.");
  return runLockedTurn(request(token), controller);
}

/** Where Convex's HTTP actions live. `NEXT_PUBLIC_CONVEX_SITE_URL` is the
 *  deployment's own answer and is preferred; deriving it from the websocket
 *  origin is the fallback, and only holds while that origin is a stock
 *  `.convex.cloud` host. */
export function lockedStreamUrl(): string {
  const site = process.env.NEXT_PUBLIC_CONVEX_SITE_URL;
  if (site) return `${site.replace(/\/$/, "")}/locked-stream`;

  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl?.endsWith(".convex.cloud")) {
    throw new Error("FES AI cannot connect to the server.");
  }
  return `${convexUrl.replace(/\.convex\.cloud$/, ".convex.site")}/locked-stream`;
}

export type LockedTurnRequest = {
  threadId: string;
  assistantId: string;
  model: string;
  thinking: boolean;
  /** The opened transcript, oldest first, ending with the new prompt. */
  messages: {
    role: "user" | "assistant";
    content: string;
    /** Data URLs. A locked thread never uploads a file to our storage, so
     *  images ride inline, straight through to the provider. */
    images?: string[];
    /** Copied from a chat another person shared: the model gets it as theirs. */
    fromSharedChat?: boolean;
  }[];
  /** A Clerk token for the Convex audience — the HTTP action has no session
   *  of its own to read. */
  token: string;
  /** The attempt this tab runs (sendLockedMessage / resetLockedTurn). */
  attemptId?: string;
};

/**
 * Run one locked turn, painting into the live store as it goes. Resolves
 * once the reply has finished, been stopped, or failed — the caller seals
 * whatever came back and writes it to the message row.
 */
export async function runLockedTurn(
  request: LockedTurnRequest,
  /** From beginLockedTurn, when the caller had to wait before this. */
  begun?: AbortController,
): Promise<LockedTurnResult> {
  const { assistantId } = request;
  const controller = begun ?? beginLockedTurn(assistantId);
  const mine = () => owners.get(assistantId) === controller;
  /* Paint only while this attempt still owns the row's buffer. */
  const paint = (next: Partial<LockedTurnState>) => {
    if (mine()) patch(assistantId, next);
  };
  const painted = () => (mine() ? (turns.get(assistantId)?.text ?? "") : "");
  const release = () => {
    if (controllers.get(assistantId) === controller) controllers.delete(assistantId);
  };
  /* Stopped while the caller was still getting ready (a token on its way):
     nothing has been sent, and nothing will be. */
  if (controller.signal.aborted) {
    release();
    return { text: painted(), stopped: true };
  }

  let outputTokens: number | undefined;
  let durationMs: number | undefined;
  let error: string | undefined;
  let settled = false;

  /* A locked turn is driven from this tab, so a connection that opens and
     then says nothing has nobody else to notice it — the reply would sit on
     "Thinking…" until the user gave up, with no error and nothing to retry.
     The clock restarts on every event, so a long reply is never cut off;
     only a silent one is. */
  let silent: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const heard = () => {
    clearTimeout(silent);
    silent = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SILENCE_TIMEOUT_MS);
  };
  heard();

  try {
    const response = await fetch(lockedStreamUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${request.token}`,
      },
      body: JSON.stringify({
        threadId: request.threadId,
        assistantId: request.assistantId,
        model: request.model,
        thinking: request.thinking,
        messages: request.messages,
        ...(request.attemptId ? { attemptId: request.attemptId } : {}),
      }),
      signal: controller.signal,
    });

    if (!response.body) {
      throw new Error("The server sent no reply. Try again.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    /* `done` and `error` are terminal: the turn is over the moment one
       lands, and the server still has billing to settle before it closes
       its end. Waiting for the close would hold the reply unsealed for an
       Autumn round trip it has no reason to wait on. */
    let finished = false;

    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      /* Parse on newlines only: a chunk boundary lands mid-object often
         enough that anything else would drop tokens. */
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const raw = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!raw) continue;

        let event: TurnEvent;
        try {
          event = JSON.parse(raw) as TurnEvent;
        } catch {
          continue;
        }

        heard();
        switch (event.t) {
          case "delta":
            paint({
              text: painted() + event.v,
              started: true,
            });
            break;
          case "reasoning":
            paint({
              reasoning:
                (mine() ? (turns.get(assistantId)?.reasoning ?? "") : "") + event.v,
            });
            break;
          case "done":
            outputTokens = event.outputTokens;
            durationMs = event.durationMs;
            finished = true;
            break;
          case "error":
            error = event.message;
            finished = true;
            break;
          case "settled":
            settled = true;
            finished = true;
            break;
        }
      }
    }

    /* The server closes every turn with `done`, `error` or `settled`. A
       body that ends without one (a crashed action's 500, a proxy's error
       page, a connection cut mid-reply) is a failure: sealing it as finished
       would pass half an answer off as the whole one. */
    if (!finished && !controller.signal.aborted) {
      error = painted() ? LOCKED_CUT_OFF_MESSAGE : LOCKED_NO_REPLY_MESSAGE;
    }

    // Let go of our end. The turn's own promise on the server carries on to
    // the books whether or not we're still listening.
    void reader.cancel().catch(() => {});
  } catch (cause) {
    const aborted = cause instanceof DOMException && cause.name === "AbortError";
    if (timedOut) {
      error = "The model stopped responding. Try again.";
    } else if (!aborted) {
      // Any other abort is the user pressing Stop, not a failure — the text
      // already painted is the reply, and the caller seals it as stopped.
      error =
        cause instanceof Error
          ? cause.message
          : "FES AI cannot generate this reply. Try again.";
    }
  } finally {
    clearTimeout(silent);
  }

  const stopped = controller.signal.aborted && !timedOut;
  const text = painted();
  release();
  return {
    text,
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(error ? { error } : {}),
    ...(stopped ? { stopped: true } : {}),
    ...(settled ? { settled: true } : {}),
  };
}
