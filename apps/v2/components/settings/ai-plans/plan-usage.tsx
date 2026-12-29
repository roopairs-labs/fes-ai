"use client";

import type { UsageWindow } from "@whirl/backend/convex/aiPlans/tables";

import { useClock } from "@/lib/use-clock";
import { UsageMeter } from "../../usage-meter";
import { limitName, resetTime } from "./plan-words";

function Window({ usedPercent, resetsAt, windowMinutes }: UsageWindow) {
  const left = Math.max(0, 100 - usedPercent);
  return (
    <div>
      <div className="flex justify-between gap-3 text-xs/4 text-muted-foreground">
        <span>{limitName(windowMinutes)}</span>
        <span className="text-right tabular-nums">
          {left}% left · resets {resetTime(resetsAt)}
        </span>
      </div>
      {/* The line above says it all. */}
      <div aria-hidden>
        <UsageMeter remainingPct={left} className="mt-1.5" />
      </div>
    </div>
  );
}

/* What is left of a plan's limits, as of its last answer. A limit that has
   reset since says nothing until the provider speaks again. */
export function PlanUsage({ windows }: { windows: UsageWindow[] }) {
  /* A count, so that the row is drawn again when one runs out. */
  useClock((now) => windows.filter(({ resetsAt }) => resetsAt > now).length);
  const current = windows.filter(({ resetsAt }) => resetsAt > Date.now());
  if (current.length === 0) return null;
  return (
    <div className="space-y-2.5">
      {current.map((window, index) => (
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
