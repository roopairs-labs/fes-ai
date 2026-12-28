import { useEffect } from "react";

/* Clerk tells our server about a new account within about a second. When that
   message never came, our server can have Clerk send another one (app/api/confirm-email).
   The screens hear the result from Convex, like any other change. */

/** How long Clerk's first message gets before we ask for another. Longer than it
 *  takes to notice an outage (OFFLINE_HINT_DELAY_MS), when asking would fail. */
export const FIRST_MESSAGE_MS = 3_000;
const TIMEOUT_MS = 10_000;
/** The waits before each new try, once we've asked. */
const TRY_AGAIN_MS = [1_000, 2_000, 4_000];

export const STILL_CONFIRMING = "We're still confirming your email. Wait a few minutes, then try again.";

/** Never fails: the person's screen already says what to do when nothing comes of it. */
async function askForMessage(): Promise<void> {
  try {
    await fetch("/api/confirm-email", { method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {}
}

/** Asks once for each time someone is left waiting for their address. */
export function useConfirmEmail(waiting: boolean) {
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(() => void askForMessage(), FIRST_MESSAGE_MS);
    return () => clearTimeout(id);
  }, [waiting]);
}

const isUnconfirmed = (error: unknown) =>
  (error as { data?: { code?: unknown } } | null)?.data?.code === "EMAIL_NOT_CONFIRMED";

/** Sends something that needs a confirmed address. If ours isn't there yet, it
 *  asks for it and tries again for a few seconds. */
export async function sendOnceConfirmed<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (!isUnconfirmed(error)) throw error;
  }
  await askForMessage();
  for (const wait of TRY_AGAIN_MS) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      return await send();
    } catch (error) {
      if (!isUnconfirmed(error)) throw error;
    }
  }
  throw Object.assign(new Error(STILL_CONFIRMING), { data: { code: "EMAIL_NOT_CONFIRMED", message: STILL_CONFIRMING } });
}
