import { ConvexError, type Value } from "convex/values";

import { ComposioApiError, ComposioNotConfiguredError } from "./composioApi";

// What people read when a connector call fails. Composio writes its errors
// for developers (status codes, auth config ids), so those go to the log and
// the person gets a sentence that says what to do next.

const UNREACHABLE = "The connection service didn't answer. Try again in a moment.";

/** Both places a sign-in comes back to (finish.ts and flow.completeVerifiedAuth). */
export const SIGN_IN_NOT_FINISHED = "The sign-in didn't finish. Try connecting again.";

/** The page a sign-in comes back to, opened when none is waiting to be finished. */
export const SIGN_IN_OVER = "This sign-in already finished or was cancelled. Check the connection in Integrations.";

/** No answer, a conflict, a rate limit or an outage is worth another try.
 *  Any other answer is a refusal, and the same request gets it again. */
export function isTransient(error: unknown): boolean {
  if (error instanceof ComposioNotConfiguredError) return false;
  const status = error instanceof ComposioApiError ? error.status : undefined;
  return status === undefined || status === 408 || status === 409 || status === 429 || status >= 500;
}

/** The sentence for a failed call. `refused` is what this caller says when
 *  trying again in a moment won't help. */
export function connectorErrorText(error: unknown, refused: string): string {
  if (error instanceof ComposioNotConfiguredError) return error.message;
  console.warn(
    "[connectors] Composio request failed:",
    error instanceof ComposioApiError ? `${error.status} ${error.message}` : error,
  );
  return isTransient(error) ? UNREACHABLE : refused;
}

/** The same as an error the app can show. Convex replaces any other error's
 *  text with "Server Error" in production. */
export function userFacing(error: unknown, refused: string): ConvexError<Value> {
  return error instanceof ConvexError ? error : new ConvexError(connectorErrorText(error, refused));
}
