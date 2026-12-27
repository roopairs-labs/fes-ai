"use client";

import { useCustomer } from "autumn-js/react";

import {
  formatFreeMessagesLeft,
  formatResetsIn,
  readUsageSummary,
} from "@/lib/plan";
import { PlanBadge } from "../plan-badge";
import { UsageMeter } from "../usage-meter";
import { SettingsCard } from "./settings-rows";
import { MeterCardSkeleton } from "./usage/meter-card-skeleton";

/* The user-menu usage block, re-cut for the roomier settings card. */
export function UsageCard() {
  const { customer } = useCustomer();

  if (!customer) return <MeterCardSkeleton />;

  const usage = readUsageSummary(customer);

  return (
    <SettingsCard>
      <div className="p-4">
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm font-medium">Usage</span>
          {usage.planId ? (
            <PlanBadge plan={usage.planId} className="h-3 w-auto" />
          ) : (
            <span className="text-xs text-muted-foreground">
              {usage.planName}
            </span>
          )}
        </div>
        {usage.freeMessages ? (
          <>
            <UsageMeter remainingPct={usage.remainingPct} className="mt-3" />
            <div className="mt-2 flex items-center justify-between gap-4 text-[13px]/[18px] text-muted-foreground">
              <span className="truncate">
                {usage.nextResetAt
                  ? `Resets in ${formatResetsIn(usage.nextResetAt)}`
                  : "This period"}
              </span>
              <span className="shrink-0 font-medium whitespace-nowrap text-foreground">
                {formatFreeMessagesLeft(usage.freeMessages)}
              </span>
            </div>
          </>
        ) : usage.unlimited ? (
          <p className="mt-1 text-[13px]/[18px] text-muted-foreground">
            Unlimited
          </p>
        ) : (
          <>
            <UsageMeter remainingPct={usage.remainingPct} className="mt-3" />
            <div className="mt-2 flex items-center justify-between gap-4 text-[13px]/[18px] text-muted-foreground">
              <span className="truncate">
                {usage.nextResetAt
                  ? `Resets in ${formatResetsIn(usage.nextResetAt)}`
                  : "This period"}
              </span>
              <span className="shrink-0 font-medium tabular-nums whitespace-nowrap text-foreground">
                {Math.round(usage.remainingPct)}% left
              </span>
            </div>
          </>
        )}
      </div>
    </SettingsCard>
  );
}
