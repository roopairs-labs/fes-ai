/* The free tier (convex/freeTier): someone on the deployment's shared
   OpenRouter key runs every chat on one fast model with a daily message
   cap. Pure helpers here so they test without React; the hook lives in
   lib/use-free-tier.ts. */

import type { FreeTierStatus } from "@whirl/backend/convex/freeTier/usage";

export type ActiveFreeTier = Extract<FreeTierStatus, { active: true }>;

/** Today in UTC, "YYYY-MM-DD": the day the server counts against. */
export function utcDay(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The server says "shared key"; the plan decides whether that's capped.
 *  Billing off means no plans, so the shared key alone decides. A billed
 *  plan still loading (null) reads as free: the server enforces anyway,
 *  and a paid user simply sees the note vanish once the plan lands. */
export function activeFreeTier({
  status,
  billing,
  isPaid,
}: {
  status: FreeTierStatus | null | undefined;
  billing: boolean;
  isPaid: boolean | null;
}): ActiveFreeTier | null {
  if (!status?.active) return null;
  if (billing && isPaid === true) return null;
  return status;
}

/** "openai/gpt-5.4-nano" reads as "gpt-5.4-nano". */
export function modelLabelFromSlug(slug: string): string {
  return slug.slice(slug.lastIndexOf("/") + 1) || slug;
}

/** "27 of 30 free messages left today", or the cap-hit version. */
export function freeMessagesLeftLabel({
  remaining,
  dailyLimit,
}: Pick<ActiveFreeTier, "remaining" | "dailyLimit">): string {
  if (remaining <= 0) return "No free messages left today.";
  return `${remaining} of ${dailyLimit} free messages left today.`;
}
