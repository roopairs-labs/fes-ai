import { isTransientConvexError } from "./transient";

/* What the user reads when a turn fails. A busy deployment is not the
   model's fault and "Function execution timed out" means nothing to an
   operator, so that case gets a plain sentence that keeps the cards above
   it in play. Provider failures keep their own message. */
export const BUSY_TURN_MESSAGE =
  "I couldn't finish this reply because the server was busy for a moment. Anything I already found is still above. Try again and I'll pick it back up.";

/** The model or a tool went silent past the stall bound. */
export const STALLED_TURN_MESSAGE =
  "The model stopped responding, so I ended this reply instead of leaving you waiting. Anything I already found is still above. Try again.";

function isStallTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === "TimeoutError" &&
    /^(Chunk|Step|Total) timeout/.test(error.message)
  );
}

export function turnErrorMessage(error: unknown): string {
  if (isTransientConvexError(error)) return BUSY_TURN_MESSAGE;
  if (isStallTimeout(error)) return STALLED_TURN_MESSAGE;
  return error instanceof Error
    ? `AI provider error: ${error.message}`
    : "AI provider request failed.";
}

/** A turn that failed before the model ever started. */
export const TURN_SETUP_FAILED_MESSAGE =
  "Something went wrong before I could start this reply. Try again.";

export function setupErrorMessage(error: unknown): string {
  return isTransientConvexError(error) ? BUSY_TURN_MESSAGE : TURN_SETUP_FAILED_MESSAGE;
}
