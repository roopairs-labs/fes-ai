/* Lock and unlock read a thread's whole transcript across several pages,
   then rewrite every body in one mutation. The mutation refuses (code
   TRANSCRIPT_CHANGED) when the thread changed while the client read it, and
   the client reads it again. */

export const TRANSCRIPT_CHANGED = "TRANSCRIPT_CHANGED";
export const TRANSCRIPT_ATTEMPTS = 3;

/** The newest write among the rows read, sent so the server can tell. */
export function latestUpdatedAt(
  messages: readonly { createdAt: number; updatedAt?: number }[],
): number {
  let latest = 0;
  for (const message of messages) {
    latest = Math.max(latest, message.updatedAt ?? message.createdAt);
  }
  return latest;
}

export function isTranscriptChanged(error: unknown): boolean {
  const data = (error as { data?: unknown } | null)?.data;
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { code?: unknown }).code === TRANSCRIPT_CHANGED
  );
}

/** Run a read-then-rewrite, again from a fresh read while it reports the
 *  transcript changed underneath it, up to TRANSCRIPT_ATTEMPTS times. */
export async function retryWhileTranscriptChanges<T>(
  attempt: () => Promise<T>,
  attempts = TRANSCRIPT_ATTEMPTS,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!isTranscriptChanged(error) || tries >= attempts) throw error;
    }
  }
}
