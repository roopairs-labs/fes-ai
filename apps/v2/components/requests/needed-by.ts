import { useSyncExternalStore } from "react";
import type { ServiceRequestUrgency } from "@whirl/backend/convex/serviceRequests/validators";

const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const startOfWeek = (at: number) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay()).getTime();
};
const monthDay = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** How soon the work is needed, in words that stay true after the day it was
 *  asked for. Weeks start on Sunday. */
export function neededBy(urgency: ServiceRequestUrgency, askedAt: number, now: number): string {
  if (urgency === "today") {
    return startOfDay(askedAt) === startOfDay(now) ? "Needed today" : `Needed ${monthDay(askedAt)}`;
  }
  if (urgency === "this_week") {
    const week = startOfWeek(askedAt);
    return week === startOfWeek(now) ? "Needed this week" : `Needed the week of ${monthDay(week)}`;
  }
  return urgency === "emergency" ? "Emergency" : "Flexible timing";
}

const everyMinute = (check: () => void) => {
  const timer = setInterval(check, 60_000);
  return () => clearInterval(timer);
};
const today = () => startOfDay(Date.now());

/** The start of today, also on a page left open past midnight. */
export function useToday(): number {
  return useSyncExternalStore(everyMinute, today, today);
}
