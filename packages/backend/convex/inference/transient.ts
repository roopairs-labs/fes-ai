/* Convex runs every query and mutation under a 1 s limit. On a loaded
   deployment a cheap indexed read can still blow it (QA saw "Function
   execution timed out (maximum duration: 1s)" on a no-op purge and on the
   turn's own request read), and that one blip used to end the whole turn.
   Convex also gives up on a mutation whose rows kept changing under it, such
   as everyone's daily free message count when many people write at once.
   A timed-out query read nothing, and neither mutation committed anything, so
   running it again is safe. Anything else is a real error and surfaces. */

const TRANSIENT_PATTERNS = [
  /Function execution timed out/i,
  /Function execution took too long/i,
  /Too many concurrent (requests|operations)/i,
  /changed while (this mutation|it) was being run/i,
];

export function isTransientConvexError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : null;
  return message !== null && TRANSIENT_PATTERNS.some((pattern) => pattern.test(message));
}

export type RetryOptions = {
  /** Total tries, first included. */
  attempts?: number;
  /** Wait before the second try; doubles after each failure. */
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function retryTransient<T>(
  run: () => Promise<T>,
  { attempts = 3, delayMs = 250, sleep = wait }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts || !isTransientConvexError(error)) throw error;
      await sleep(delayMs * 2 ** (attempt - 1));
    }
  }
}
