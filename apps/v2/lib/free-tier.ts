/* The free tier (convex/freeTier): someone on the deployment's shared
   OpenRouter key runs every chat on one fast model with a daily message
   cap. Pure helpers here so they test without React; the hook lives in
   lib/use-free-tier.ts. */

import type { FreeTierStatus } from "@whirl/backend/convex/freeTier/usage";

import type { FreeCapReason } from "./messages";

export type ActiveFreeTier = Extract<FreeTierStatus, { active: true }>;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Today in UTC, "YYYY-MM-DD": the day the server counts against. */
export function utcDay(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** When the count running at `at` resets: the next 00:00 UTC. */
export function freeResetAt(at: number): number {
  return (Math.floor(at / MS_PER_DAY) + 1) * MS_PER_DAY;
}

/** "at 4:00 PM", "tomorrow at 7:00 PM" or "at midnight", on the reader's own
 *  clock. A reset is never more than a day away, so that covers it. */
export function resetTimeLabel(resetsAt: number, now: number): string {
  const reset = new Date(resetsAt);
  if (reset.getHours() === 0 && reset.getMinutes() === 0) return "at midnight";
  const time = reset.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const today = reset.toDateString() === new Date(now).toDateString();
  return today ? `at ${time}` : `tomorrow at ${time}`;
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

/** "27 of 30 free messages left.", or the cap-hit version. */
export function freeMessagesLeftLabel({
  remaining,
  dailyLimit,
}: Pick<ActiveFreeTier, "remaining" | "dailyLimit">): string {
  if (remaining <= 0) return "No free messages left.";
  return `${remaining} of ${dailyLimit} free messages left.`;
}

/** "30 free messages a day", for screens that say what anyone gets. */
export function freeDailyLabel(perDay: number): string {
  return `${perDay} free ${perDay === 1 ? "message" : "messages"} a day`;
}

/** The one thing every plan screen says while billing is off. */
export const NO_PAID_PLANS =
  "FES AI is free right now. There are no paid plans.";

/** What a reply refused at a daily cap says. `resets` is when the count
 *  resets (resetTimeLabel), or null once it has. */
export function freeCapCopy(
  reason: FreeCapReason,
  resets: string | null,
): { headline: string; subline: string } {
  const ownCap = reason === "user";
  if (resets === null) {
    return {
      headline: ownCap
        ? "Your free messages have reset."
        : "The free tier has reset.",
      subline: "Try again to get this reply.",
    };
  }
  const comeBack = ownCap ? `${resets} for a fresh batch` : resets;
  return {
    headline: ownCap
      ? "You're out of free messages for now."
      : "The free tier is all tapped out for now.",
    subline: `Come back ${comeBack}, or add your own OpenRouter key in Settings > Models to keep going now.`,
  };
}
