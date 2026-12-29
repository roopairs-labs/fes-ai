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

/** "14:05" */
export function minutesAndSeconds(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** What a screen reader hears when a plan changes. The code is spelled out. */
export function planAnnouncement(plan: AiPlanView): string {
  const name = planName(plan.provider);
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
