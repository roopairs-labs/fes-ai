import type { AiPlanView } from "@whirl/backend/convex/aiPlans/connections";
import { planName } from "@whirl/backend/convex/aiPlans/providers";
import type { SignInFailure } from "@whirl/backend/convex/aiPlans/tables";

/* What a plan's row says, in words. */

const FAILURES: Record<SignInFailure, (name: string) => string> = {
  denied: (name) => `${name} didn't approve the sign-in.`,
  expired: () => "The code ran out before you signed in.",
  unavailable: (name) => `We couldn't finish signing in to ${name}.`,
};

export const failureText = (name: string, reason: SignInFailure) => FAILURES[reason](name);

/** "3:40 PM" today, and "Jan 3, 3:40 PM" any other day. */
export function resetTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

/** "5-hour limit", "Weekly limit". Just "Limit" when the provider doesn't say
 *  how long it runs. */
export function limitName(minutes: number | undefined): string {
  if (!minutes) return "Limit";
  const hours = Math.max(1, Math.round(minutes / 60));
  if (hours < 24) return `${hours}-hour limit`;
  const days = Math.round(hours / 24);
  if (days === 1) return "Daily limit";
  if (days === 7) return "Weekly limit";
  if (days >= 28 && days <= 31) return "Monthly limit";
  return `${days}-day limit`;
}

/** "3:40 PM" within a day, "Jan 3" after that: a limit's line has to fit a
 *  phone on one row. */
export function shortResetTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  return at - now < 24 * 60 * 60_000
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "14:05" */
export function minutesAndSeconds(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** What a screen reader hears when a plan changes. The code is spelled out. */
export function planAnnouncement(plan: AiPlanView): string {
  const name = planName(plan.provider);
  if (plan.workspaceOff) return `Your workspace turned off using your own ${name} plan.`;
  if (plan.status === "connected" && plan.paused) return `${name} is paused.`;
  switch (plan.status) {
    case "not_connected":
      return `${name} is not connected.`;
    case "waiting":
      return `Your ${name} code is ${plan.userCode.split("").join(" ")}. Enter it on ${name}'s sign-in page.`;
    case "failed":
      return `${name} sign-in failed. ${failureText(name, plan.reason)}`;
    case "connected":
      return `${name} is connected.`;
    case "needs_reconnect":
      return `Sign in to ${name} again.`;
  }
}
