import { v } from "convex/values";

/* Email guests (docs/fes/workspaces-sharing-onboarding.md, section 3.3). */

/** Stored state. "expired" is never stored: it is a pending row past expiresAt. */
export const guestStatusValidator = v.union(
  v.literal("pending"),
  v.literal("accepted"),
  v.literal("revoked"),
);

/** What happened to the invite email, for the chat owner's list. */
export const guestEmailStateValidator = v.union(
  v.literal("not_sent_flag_off"),
  v.literal("queued"),
  v.literal("sent"),
  v.literal("failed"),
);
