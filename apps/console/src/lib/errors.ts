import { ConvexError } from "convex/values";

/**
 * The user-facing message for an error thrown by a Convex function. Convex
 * redacts plain `Error` messages to "Server Error" in production, so backend
 * code throws `ConvexError(<message>)`, or one with a code and a message, for
 * anything the user should read — this pulls that payload back out and falls
 * back for everything else.
 */
export function userErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ConvexError) {
    const { data } = error;
    if (typeof data === "string") return data;
    if (typeof data?.message === "string") return data.message;
  }
  return error instanceof Error ? error.message : fallback;
}
