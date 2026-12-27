"use client";

import type { ActiveFreeTier } from "@/lib/free-tier";
import { useFreeResetLabel } from "@/lib/use-free-tier";
import { UsageMeter } from "./usage-meter";

/* What's left of today's free messages. The account menu and the settings
   card both show this, so they can't say different things. */
export function FreeMessagesMeter({
  freeTier: { remaining, dailyLimit, members },
}: {
  freeTier: ActiveFreeTier;
}) {
  const resets = useFreeResetLabel();
  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm font-medium">Free messages</span>
        <span className="shrink-0 text-xs font-medium tabular-nums whitespace-nowrap">
          {remaining} of {dailyLimit} left
        </span>
      </div>
      <UsageMeter
        remainingPct={dailyLimit > 0 ? (remaining / dailyLimit) * 100 : 0}
        className="mt-2"
      />
      <p className="mt-1.5 text-xs text-muted-foreground">
        {members > 1 ? `Shared by ${members} people, resets` : "Resets"} {resets}
      </p>
    </>
  );
}
