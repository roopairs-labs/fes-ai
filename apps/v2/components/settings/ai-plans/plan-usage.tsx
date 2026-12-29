"use client";

import type { UsageWindow } from "@whirl/backend/convex/aiPlans/tables";

import { useClock } from "@/lib/use-clock";
import { UsageMeter } from "../../usage-meter";
import { limitName, shortResetTime } from "./plan-words";

function Window({ usedPercent, resetsAt, windowMinutes }: UsageWindow) {
  const left = Math.max(0, 100 - usedPercent);
  return (
    <div>
      <div className="flex justify-between gap-3 text-xs/4 text-muted-foreground">
        <span>{limitName(windowMinutes)}</span>
        <span className="text-right tabular-nums">
          {left}% left · resets {shortResetTime(resetsAt)}
        </span>
      </div>
      {/* The line above says it all. */}
      <div aria-hidden>
        <UsageMeter remainingPct={left} className="mt-1.5" />
      </div>
    </div>
  );
}

/** The limits that still hold. One that has reset since the provider's last
 *  answer says nothing until it speaks again. */
export function useCurrentLimits(windows: UsageWindow[] | undefined): UsageWindow[] {
  /* One mark each, so the row is drawn again when one runs out. */
  const holds = useClock(
    (now) => windows?.map(({ resetsAt }) => (resetsAt > now ? "1" : "0")).join("") ?? "",
  );
  return windows?.filter((_, index) => holds[index] === "1") ?? [];
}

/** What is left of a plan's limits, as of its last answer. */
export function PlanUsage({ windows }: { windows: UsageWindow[] }) {
  return (
    <div className="space-y-2.5">
      {windows.map((window, index) => (
        <Window key={index} {...window} />
      ))}
    </div>
  );
}

/** The room `lines` limits will take, while the answer is on its way. */
export function PlanUsagePlaceholder({ lines }: { lines: number }) {
  return (
    <div aria-hidden className="invisible mt-3 space-y-2.5">
      {Array.from({ length: lines }, (_, index) => (
        <Window key={index} usedPercent={0} resetsAt={0} />
      ))}
    </div>
  );
}

/** How many limits a plan's row will show. */
export const shownLimits = (windows: UsageWindow[] | undefined, now = Date.now()) =>
  windows?.filter(({ resetsAt }) => resetsAt > now).length ?? 0;
