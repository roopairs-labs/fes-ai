import { ConvexError } from "convex/values";

import { errorText } from "@/lib/integrations-data";

/* Server errors in words a person can act on. Purchasing errors arrive as
   plain strings; membership errors arrive as { code, message }, which the
   shared helper would otherwise print as raw JSON. */

export function orderErrorText(error: unknown, fallback: string): string {
  if (error instanceof ConvexError && error.data && typeof error.data === "object") {
    const { code, message } = error.data as { code?: unknown; message?: unknown };
    if (code === "NOT_A_MEMBER") {
      return "Purchasing is invite-only, and your account isn't on a team yet. Ask your team's owner for an invite.";
    }
    if (typeof message === "string" && message) return message;
    return fallback;
  }
  return errorText(error, fallback);
}

/** True when the server refused because the order no longer says what the
 *  person was looking at. */
export function orderChanged(error: unknown): boolean {
  return error instanceof ConvexError && (error.data as { code?: unknown } | null)?.code === "ORDER_CHANGED";
}
