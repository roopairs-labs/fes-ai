/* A time limit, and at most one second try, for a call to someone else's
   server. A request without a limit holds whatever waits on it: a chat turn, a
   connect window, a cron. The limit here covers the whole exchange (every
   round trip, reading every body, the pause before a second try), and it holds
   even where an abort signal is ignored. For actions only: a query or mutation
   has a frozen clock and no network. */

/** The longest pause before the second try. The real one varies, so many chats
    that hit the same fault don't all come back at the same moment. */
const RETRY_PAUSE_MS = 300;
/** How long a cancelled request gets to end by itself before it is left behind. */
const STOP_GRACE_MS = 100;

export class OutboundTimeoutError extends Error {
  constructor(service: string, timeoutMs: number) {
    super(`${service} didn't answer within ${timeoutMs} ms.`);
    this.name = "OutboundTimeoutError";
  }
}

/** An HTTP status that can clear by itself. 429 is one of them, but it asks for
    a wait first, so on its own it is no reason for an immediate second try. */
export function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export type OutboundLimits = {
  /** For everything together, the second try included. */
  timeoutMs: number;
  /** Which failures get a second try. Leave it out unless sending the request twice is harmless. */
  retryIf?: (error: unknown) => boolean;
};

/**
 * Runs `exchange` and returns what it returns. `exchange` reads the bodies it
 * needs itself, so the limit covers them too. Throws an OutboundTimeoutError
 * at the limit; every other error comes through as `exchange` threw it.
 */
export async function callOutbound<T>(
  service: string,
  exchange: (signal: AbortSignal) => Promise<T>,
  { timeoutMs, retryIf }: OutboundLimits,
): Promise<T> {
  const controller = new AbortController();
  const endsAt = Date.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /* The one place this aborts. In Convex's runtime a second abort() on the same
     controller throws outside any try block and ends the whole action. */
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      timer = setTimeout(reject, STOP_GRACE_MS);
    }, timeoutMs);
  });
  const attempt = () => Promise.race([exchange(controller.signal), limit]);

  try {
    return await attempt().catch(async (error: unknown) => {
      const pause = RETRY_PAUSE_MS * (0.5 + Math.random() / 2);
      if (Date.now() + pause >= endsAt || !retryIf?.(error)) throw error;
      console.warn(`[outbound] ${service} failed, trying once more`);
      await new Promise((resolve) => setTimeout(resolve, pause));
      return attempt();
    });
  } catch (error) {
    throw controller.signal.aborted ? new OutboundTimeoutError(service, timeoutMs) : error;
  } finally {
    clearTimeout(timer);
  }
}
